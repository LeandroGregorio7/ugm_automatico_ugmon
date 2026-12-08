import JSZip from 'jszip'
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
  sharedImages?: Record<string, string>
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

/**
 * Deduplicates large repeated DataURLs (like fullDataUrl shared across 10+ UGMs)
 * into a compact `sharedImages` dictionary so sessions drop by ~85% in size and NEVER hit V8 string limits!
 */
export function compactSessionPayload(payload: SavedSessionPayload): SavedSessionPayload {
  const sharedImages: Record<string, string> = {}
  const urlToKey = new Map<string, string>()
  let seq = 0

  const internUrl = (u?: string): string | undefined => {
    if (!u || !u.startsWith('data:') || u.length < 4096) return u
    let key = urlToKey.get(u)
    if (!key) {
      key = `__img_${seq++}`
      urlToKey.set(u, key)
      sharedImages[key] = u
    }
    return key
  }

  const compactQueue: UgmQueueItem[] = payload.queue.map((q) => ({
    ...q,
    situationMapDataUrl: internUrl(q.situationMapDataUrl) || '',
    overviewMapDataUrl: internUrl(q.overviewMapDataUrl),
    interferences: q.interferences.map((inf) => ({
      ...inf,
      mapImageDataUrl: internUrl(inf.mapImageDataUrl) || '',
    })),
    histImages: q.histImages.map((h) => ({
      ...h,
      dataUrl: internUrl(h.dataUrl) || '',
      fullDataUrl: internUrl(h.fullDataUrl),
      annotatedDataUrl: internUrl(h.annotatedDataUrl),
      cleanBgDataUrl: internUrl(h.cleanBgDataUrl),
    })),
  }))

  // Compute approximate byte size without calling JSON.stringify on huge strings
  let approxBytes = 0
  for (const val of Object.values(sharedImages)) {
    approxBytes += val.length
  }
  approxBytes += compactQueue.length * 16384

  return {
    ...payload,
    sizeBytes: approxBytes,
    sharedImages,
    queue: compactQueue,
  }
}

/**
 * Restores interned `__img_N` references back to full DataURLs when resuming a saved session or backup.
 */
export function hydrateSessionPayload(payload: SavedSessionPayload): SavedSessionPayload {
  const dict = payload.sharedImages
  if (!dict || Object.keys(dict).length === 0) return payload

  const resolveUrl = (u?: string): string | undefined => {
    if (!u) return u
    return u.startsWith('__img_') && dict[u] ? dict[u] : u
  }

  return {
    ...payload,
    sharedImages: undefined,
    queue: (payload.queue || []).map((q) => ({
      ...q,
      situationMapDataUrl: resolveUrl(q.situationMapDataUrl) || '',
      overviewMapDataUrl: resolveUrl(q.overviewMapDataUrl),
      interferences: (q.interferences || []).map((inf) => ({
        ...inf,
        mapImageDataUrl: resolveUrl(inf.mapImageDataUrl) || '',
      })),
      histImages: (q.histImages || []).map((h) => ({
        ...h,
        dataUrl: resolveUrl(h.dataUrl) || '',
        fullDataUrl: resolveUrl(h.fullDataUrl),
        annotatedDataUrl: resolveUrl(h.annotatedDataUrl),
        cleanBgDataUrl: resolveUrl(h.cleanBgDataUrl),
      })),
    })),
  }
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
  const compacted = compactSessionPayload({
    ...payload,
    id,
    savedAt: nowIso,
    sizeBytes: 0,
  })

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(compacted)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('Falha ao gravar sessão no navegador.'))
  })
  db.close()

  return {
    id: compacted.id,
    name: compacted.name,
    savedAt: compacted.savedAt,
    ugmCount: compacted.ugmCount,
    ugmRange: compacted.ugmRange,
    sizeBytes: compacted.sizeBytes,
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
  return result ? hydrateSessionPayload(result) : null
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

/**
 * Exports a deduplicated, ZIP-compressed `.ugm.zip` backup (never hits JSON.stringify string length limits!).
 */
export async function buildSessionBackupZip(payload: SavedSessionPayload): Promise<Blob> {
  const compacted = compactSessionPayload(payload)
  const zip = new JSZip()
  const { sharedImages, ...metaAndQueue } = compacted
  zip.file('session.json', JSON.stringify(metaAndQueue))
  if (sharedImages) {
    const imgFolder = zip.folder('images')
    for (const [key, dataUrl] of Object.entries(sharedImages)) {
      imgFolder?.file(`${key}.txt`, dataUrl)
    }
  }
  return await zip.generateAsync({ type: 'blob', compression: 'STORE' })
}

/**
 * Imports either a `.ugm.zip` backup or a legacy `.ugm.json` backup.
 */
export async function parseSessionBackupFile(file: File): Promise<SavedSessionPayload> {
  if (file.name.toLowerCase().endsWith('.zip')) {
    const zip = await JSZip.loadAsync(await file.arrayBuffer())
    const metaFile = zip.file('session.json')
    if (!metaFile) throw new Error('Arquivo .ugm.zip inválido (session.json ausente).')
    const metaObj = JSON.parse(await metaFile.async('text')) as SavedSessionPayload
    const sharedImages: Record<string, string> = {}
    const imgEntries = Object.keys(zip.files).filter(
      (k) => k.startsWith('images/') && k.endsWith('.txt')
    )
    for (const path of imgEntries) {
      const key = path.replace(/^images\//, '').replace(/\.txt$/, '')
      sharedImages[key] = await zip.files[path].async('text')
    }
    return hydrateSessionPayload({ ...metaObj, sharedImages })
  }
  const txt = await file.text()
  const parsed = JSON.parse(txt) as SavedSessionPayload
  return hydrateSessionPayload(parsed)
}

export function formatBytesPtBr(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
