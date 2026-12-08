import type { UgmQueueItem } from '@/types/ugm'

const DB_NAME = 'ugmon_sessions_db'
const DB_VERSION = 1
const STORE_NAME = 'sessions'

export interface SavedSessionMeta {
  id: string
  name: string
  savedAt: string
  ugmCount: number
  ugmRange: string
  sizeBytes: number
}

export interface SavedSessionPayload {
  id: string
  name: string
  savedAt: string
  ugmCount: number
  ugmRange: string
  sizeBytes: number
  queue: UgmQueueItem[]
  activeId: string | null
  batchStartNum: string
  batchYear: string
  batchDate: string
  batchSei: string
  batchAddress: string
  batchAuthor: string
  batchReg: string
  detectMinConf: number
  detectMinArea: number
  detectMinRect: number
  detectMinEdge: number
  borderMaskColor: string
}

function openSessionDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('Erro ao abrir IndexedDB local.'))
  })
}

export async function saveSessionToDb(
  payload: Omit<SavedSessionPayload, 'id' | 'savedAt' | 'sizeBytes'> & { id?: string }
): Promise<SavedSessionMeta> {
  const db = await openSessionDb()
  const nowIso = new Date().toISOString()
  const id = payload.id || `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const fullObj: SavedSessionPayload = {
    ...payload,
    id,
    savedAt: nowIso,
    sizeBytes: 0,
  }
  // Estimate storage size in bytes accurately
  const serializedLen = new Blob([JSON.stringify(fullObj)]).size
  fullObj.sizeBytes = serializedLen

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(fullObj)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('Falha ao gravar sessão no navegador.'))
  })
  db.close()

  return {
    id: fullObj.id,
    name: fullObj.name,
    savedAt: fullObj.savedAt,
    ugmCount: fullObj.ugmCount,
    ugmRange: fullObj.ugmRange,
    sizeBytes: fullObj.sizeBytes,
  }
}

export async function listSavedSessions(): Promise<SavedSessionMeta[]> {
  const db = await openSessionDb()
  const metas = await new Promise<SavedSessionMeta[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const store = tx.objectStore(STORE_NAME)
    const req = store.openCursor()
    const out: SavedSessionMeta[] = []
    req.onsuccess = () => {
      const cursor = req.result
      if (cursor) {
        const v = cursor.value as SavedSessionPayload
        out.push({
          id: v.id,
          name: v.name,
          savedAt: v.savedAt,
          ugmCount: v.ugmCount,
          ugmRange: v.ugmRange,
          sizeBytes: v.sizeBytes || 0,
        })
        cursor.continue()
      } else {
        resolve(out)
      }
    }
    req.onerror = () => reject(req.error || new Error('Erro ao listar sessões salvas.'))
  })
  db.close()
  return metas.sort((a, b) => b.savedAt.localeCompare(a.savedAt))
}

export async function loadSessionFromDb(id: string): Promise<SavedSessionPayload | null> {
  const db = await openSessionDb()
  const result = await new Promise<SavedSessionPayload | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).get(id)
    req.onsuccess = () => resolve((req.result as SavedSessionPayload) || null)
    req.onerror = () => reject(req.error || new Error('Erro ao carregar sessão.'))
  })
  db.close()
  return result
}

export async function deleteSessionFromDb(id: string): Promise<void> {
  const db = await openSessionDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('Erro ao excluir sessão.'))
  })
  db.close()
}

export async function clearAllSessionsFromDb(): Promise<void> {
  const db = await openSessionDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).clear()
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('Erro ao limpar sessões.'))
  })
  db.close()
}

export function formatBytesPtBr(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
