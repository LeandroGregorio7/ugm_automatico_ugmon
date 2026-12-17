import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  BookOpen,
  FolderOpen,
  Save,
  Camera,
  CheckCircle2,
  Crosshair,
  FileDown,
  FileText,
  Hash,
  HelpCircle,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  MapPin,
  Pentagon,
  Play,
  Plus,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react'
import ImageAnnotationEditor, { renderCompositeAnnotatedImage, type CropViewport } from '@/components/ImageAnnotationEditor'
import {
  buildSessionBackupZip,
  clearAllSessionsFromDb,
  deleteSessionFromDb,
  formatBytesPtBr,
  listSavedSessions,
  loadSessionFromDb,
  parseSessionBackupFile,
  saveSessionToDb,
  type SavedSessionMeta,
  type SavedSessionPayload,
} from '@/lib/session-storage'
import {
  DEFAULT_PORTAL_SETTINGS,
  captureNativeLayerMaps,
  createUgmMapRuntime,
  isolateInterferenceLayerLive,
  mountInlineInterferenceMap,
  recaptureInterferenceDynamic,
  recaptureSingleInterferenceMap,
  recaptureSituationMapOnly,
  refreshInterferenceClasses,
  runSpatialInterference,
  showQueueOnArcGISView,
  type IdentifiedFeatureInfo,
  type InlineInterferenceController,
  type UgmMapRuntime,
} from '@/lib/arcgis-ugm'
import {
  computeGeometryMetrics,
  deduplicateOverlappingPointsAndPolygons,
  extractFeatureAddress,
  createPointBuffer,
  parseUploadedGeoFiles,
  uid,
  utm23sToLatLon,
} from '@/lib/geo-utils'
import {
  detectBuildingsInRegionWithMobileSam,
  detectBuildingsWithMobileSam,
  mergeAutoBoxesDeduplicated,
} from '@/lib/mobilesam-onnx'
import {
  DEFAULT_DETECTION_OPTIONS,
  analyzeConfidenceProfile,
  computeTemporalChanges,
  detectBuildingsInImage,
  loadImage,
  renderAnnotatedDetectionImage,
  renderCleanBackgroundImage,
  renderCroppedPolygonBundle,
  type BorderMaskColor,
  type EnabledRoofColors,
  type ConfidenceProfileAnalysis,
  type TemporalCountRow,
} from '@/lib/building-detector'
import {
  buildDocxBlob,
  downloadBlob,
  exportBatchDocxZip,
  exportReportPdf,
  exportReportPng,
  renderOccupancyChartDataUrl,
} from '@/lib/report-export'
import {
  sortInterferencesOfficial,
  type InterferenceGroup,
  type InterferenceResult,
  PortalSettings,
  SimpleGeoJSONFeature,
  UgmQueueItem,
} from '@/types/ugm'

const SETTINGS_KEY = 'ugm-dflegal-arcgis-settings-v1'
const LOGO_URL = `${import.meta.env.BASE_URL}assets/logo-dflegal.jpeg`

type TabKey = 'input' | 'triage' | 'history' | 'report'

function loadSavedSettings(): PortalSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) return { ...DEFAULT_PORTAL_SETTINGS, ...JSON.parse(raw) }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_PORTAL_SETTINGS
}


function InlineInterferenceMapFrame({
  runtime,
  item,
  inf,
  onSaveCapture,
  onClose,
}: {
  runtime: UgmMapRuntime
  item: UgmQueueItem
  inf: InterferenceResult
  onSaveCapture: (dataUrl: string, refreshed?: Partial<InterferenceResult> | null) => void
  onClose: () => void
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const ctrlRef = useRef<InlineInterferenceController | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [identifyOn, setIdentifyOn] = useState(true)
  const [identified, setIdentified] = useState<IdentifiedFeatureInfo | null>(null)
  const [errMsg, setErrMsg] = useState('')

  useEffect(() => {
    let alive = true
    let localCtrl: InlineInterferenceController | null = null
    setLoading(true)
    setErrMsg('')
    setIdentified(null)

    const init = async () => {
      if (!hostRef.current) return
      try {
        const ctrl = await mountInlineInterferenceMap(
          hostRef.current,
          runtime,
          item,
          inf,
          (info) => {
            if (alive) setIdentified(info)
          }
        )
        if (!alive) {
          ctrl?.destroy()
          return
        }
        if (!ctrl) {
          setErrMsg('Camada não encontrada no WebMap atual.')
          setLoading(false)
          return
        }
        localCtrl = ctrl
        ctrlRef.current = ctrl
        ctrl.setIdentifyActive(true)
        setLoading(false)
      } catch (e) {
        if (alive) {
          setErrMsg(e instanceof Error ? e.message : 'Erro ao abrir mapa interativo.')
          setLoading(false)
        }
      }
    }
    init()

    return () => {
      alive = false
      ctrlRef.current = null
      localCtrl?.destroy()
    }
  }, [runtime, item.id, inf.id, inf.layerId])

  useEffect(() => {
    ctrlRef.current?.setIdentifyActive(identifyOn)
    if (!identifyOn) setIdentified(null)
  }, [identifyOn])

  const handleSave = async () => {
    if (!ctrlRef.current || saving) return
    setSaving(true)
    try {
      // Automatically refresh multi-class proportions & legible legend if live layer has >1 class
      const refreshed = await refreshInterferenceClasses(runtime, item, inf)
      const shouldApplyClasses =
        refreshed &&
        ((refreshed.legendItems?.length || 0) >= 2 || (inf.legendItems?.length || 0) <= 1)
      const infToStamp: InterferenceResult = shouldApplyClasses
        ? { ...inf, ...refreshed }
        : inf
      const dataUrl = await ctrlRef.current.captureScreenshot(infToStamp)
      onSaveCapture(dataUrl, shouldApplyClasses ? refreshed : null)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="relative w-full h-full bg-slate-900 select-none">
      <div ref={hostRef} className="w-full h-full" />

      {loading && (
        <div className="absolute inset-0 bg-slate-900/75 text-white flex items-center justify-center text-xs font-medium z-20">
          Carregando camada interativa ({inf.layerName})...
        </div>
      )}

      {errMsg && (
        <div className="absolute inset-0 bg-slate-900/85 text-rose-200 flex flex-col items-center justify-center gap-2 p-4 text-xs z-20">
          <span>{errMsg}</span>
          <button
            onClick={onClose}
            className="px-2.5 py-1 rounded bg-white text-slate-900 font-semibold text-[11px]"
          >
            Voltar à imagem
          </button>
        </div>
      )}

      {/* Top-left interactive navigation + identify toolbar */}
      {!loading && !errMsg && (
        <div className="absolute top-2 left-2 z-10 flex flex-wrap items-center gap-1 bg-slate-900/85 backdrop-blur-sm p-1 rounded shadow-md border border-slate-700">
          <button
            onClick={() => ctrlRef.current?.zoomIn()}
            className="px-2 py-0.5 rounded bg-white/95 hover:bg-white text-slate-900 text-[10px] font-bold"
            title="Aproximar zoom (também funciona com a roda do mouse)"
          >
            + Zoom
          </button>
          <button
            onClick={() => ctrlRef.current?.zoomOut()}
            className="px-2 py-0.5 rounded bg-white/95 hover:bg-white text-slate-900 text-[10px] font-bold"
            title="Afastar zoom (também funciona com a roda do mouse)"
          >
            − Zoom
          </button>
          <button
            onClick={() => ctrlRef.current?.centerUgm()}
            className="px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-white text-[10px] font-semibold"
            title="Centralizar na poligonal da UGM"
          >
            UGM
          </button>
          <button
            onClick={() => ctrlRef.current?.fitLayer()}
            className="px-2 py-0.5 rounded bg-amber-400 hover:bg-amber-300 text-slate-950 text-[10px] font-bold"
            title="Enquadrar poligonal inteira da camada"
          >
            Enquadrar Camada
          </button>
          <button
            onClick={() => setIdentifyOn((v) => !v)}
            className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
              identifyOn
                ? 'bg-cyan-500 text-slate-950 border-cyan-300'
                : 'bg-slate-800 text-slate-200 border-slate-600 hover:bg-slate-700'
            }`}
            title="Ativar/desativar ferramenta de identificação ao clicar no mapa"
          >
            ⓘ Identificar {identifyOn ? 'ON' : 'OFF'}
          </button>
        </div>
      )}

      {/* Top-right floating Identify Inspector card */}
      {identified && (
        <div className="absolute top-2 right-2 z-20 w-[265px] max-h-[78%] overflow-y-auto bg-white/97 border border-slate-400 rounded shadow-xl text-[10px] text-slate-900">
          <div className="bg-[#0F3D5E] text-white px-2 py-1 font-bold flex items-center justify-between gap-1 sticky top-0">
            <span className="truncate">ⓘ Identificação — {identified.layerName}</span>
            <button
              onClick={() => setIdentified(null)}
              className="px-1 rounded hover:bg-white/20 font-bold"
              title="Fechar identificação"
            >
              ×
            </button>
          </div>
          <div className="p-2 space-y-1.5">
            <div className="flex items-start gap-1.5 pb-1 border-b border-slate-200">
              <span
                className="inline-block w-4 h-3 shrink-0 mt-0.5 border"
                style={{
                  backgroundColor:
                    identified.legendColor && identified.legendColor !== 'transparent'
                      ? identified.legendColor
                      : '#FFFFFF',
                  borderColor: identified.legendOutlineColor || '#0F3D5E',
                }}
              />
              <span className="font-bold text-[#0F3D5E] leading-tight">
                {identified.classLabel}
              </span>
            </div>
            {identified.attributes.length > 0 ? (
              <div className="space-y-0.5">
                {identified.attributes.map((a, i) => (
                  <div key={i} className="grid grid-cols-[88px_1fr] gap-1 leading-tight">
                    <span className="font-semibold text-slate-600 truncate" title={a.key}>
                      {a.key}:
                    </span>
                    <span className="text-slate-900 break-words">{a.value}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-slate-500 italic">Sem atributos adicionais nesta feição.</div>
            )}
          </div>
        </div>
      )}

      {/* Bottom hint + Save / Close actions */}
      {!loading && !errMsg && (
        <div className="absolute bottom-2 left-2 right-2 z-10 flex flex-wrap items-center justify-between gap-1.5 pointer-events-none">
          <span className="px-2 py-0.5 rounded bg-slate-900/80 text-slate-100 text-[9px] pointer-events-auto">
            Arraste para mover • Roda do mouse para zoom • {identifyOn ? 'Clique em qualquer área para identificar' : 'Identificação pausada'}
          </span>
          <div className="flex items-center gap-1 pointer-events-auto">
            <button
              disabled={saving}
              onClick={handleSave}
              className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold shadow"
            >
              {saving ? 'Salvando captura...' : '✓ Salvar Captura no Relatório'}
            </button>
            <button
              disabled={saving}
              onClick={onClose}
              className="px-2 py-1 rounded bg-slate-800/90 hover:bg-slate-700 text-white text-[10px] font-semibold border border-slate-600"
            >
              Fechar
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function App() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null)
  const runtimeRef = useRef<UgmMapRuntime | null>(null)
  const reportRootRef = useRef<HTMLDivElement | null>(null)
  const isCapturingRef = useRef(false)
  const lastMultiDetectRef = useRef<Array<{
    img: { year: string; dataUrl: string; label: string }
    buildings: Awaited<ReturnType<typeof detectBuildingsInImage>>['buildings']
    polygons: Awaited<ReturnType<typeof detectBuildingsInImage>>['polygons']
  }>>([])

  const [settings, setSettings] = useState<PortalSettings>(loadSavedSettings)
  const [mapStatus, setMapStatus] = useState<'connecting' | 'ready' | 'error'>('connecting')
  const [mapError, setMapError] = useState('')
  const [layerCount, setLayerCount] = useState(0)
  const [busyMessage, setBusyMessage] = useState('')
  const [toast, setToast] = useState('')
  const [logs, setLogs] = useState<string[]>([])
  const [showLogs, setShowLogs] = useState(false)
  const [triageScope, setTriageScope] = useState<'batch' | 'item'>('batch')
  const [captureZoom, setCaptureZoom] = useState<number | 'current'>(17)

  const [activeTab, setActiveTab] = useState<TabKey>('input')
  const [showPortalModal, setShowPortalModal] = useState(false)
  const [showHelpModal, setShowHelpModal] = useState(false)
  const [showSessionModal, setShowSessionModal] = useState(false)
  const [savedSessions, setSavedSessions] = useState<SavedSessionMeta[]>([])
  const [sessionNameInput, setSessionNameInput] = useState('')
  const [sessionBusy, setSessionBusy] = useState(false)
  const [showMethodModal, setShowMethodModal] = useState(false)

  // Batch metadata defaults
  const [batchStartNum, setBatchStartNum] = useState('167')
  const [batchYear, setBatchYear] = useState('2026')
  const [batchDate, setBatchDate] = useState(() => new Date().toLocaleDateString('pt-BR'))
  const [batchSei, setBatchSei] = useState('04017-00032383/2025-03')
  const [batchAddress, setBatchAddress] = useState('Distrito Federal')
  const [batchAuthor, setBatchAuthor] = useState('Leandro da Silva Gregorio')
  const [batchReg, setBatchReg] = useState('183991-8')

  // Coordinate input state
  const [coordText, setCoordText] = useState('')
  const [coordCrs, setCoordCrs] = useState<'wgs84' | 'utm23s'>('wgs84')
  const [coordBuffer, setCoordBuffer] = useState(0)

  // Queue state
  const [queue, setQueue] = useState<UgmQueueItem[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [uploadHistYear, setUploadHistYear] = useState('auto')
  const [detectMinConf, setDetectMinConf] = useState(DEFAULT_DETECTION_OPTIONS.minConfidence)
  const [detectMinArea, setDetectMinArea] = useState(DEFAULT_DETECTION_OPTIONS.minAreaPx)
  const [detectMinRect, setDetectMinRect] = useState(DEFAULT_DETECTION_OPTIONS.minRectangularity ?? 0.52)
  const [detectMinEdge, setDetectMinEdge] = useState(DEFAULT_DETECTION_OPTIONS.minEdgeContrast ?? 0.16)
  const [detectColors, setDetectColors] = useState<EnabledRoofColors>({ branco: true, cinza: true, laranja: true })
  const [confProfile, setConfProfile] = useState<ConfidenceProfileAnalysis | null>(null)
  const [borderMaskColor, setBorderMaskColor] = useState<BorderMaskColor>('none')
  const [multiPolySummary, setMultiPolySummary] = useState<
    Array<{ polygonIndex: number; cx: number; cy: number; rows: TemporalCountRow[] }>
  >([])
  const [polyUgmMap, setPolyUgmMap] = useState<Record<number, string>>({})
  const [inspectorIdx, setInspectorIdx] = useState<number | null>(null)
  const [activeInteractiveInfId, setActiveInteractiveInfId] = useState<string | null>(null)
  const [mapEditorTarget, setMapEditorTarget] = useState<
    { kind: 'situation' } | { kind: 'interference'; infId: string } | null
  >(null)

  const activeItem = useMemo(
    () => queue.find((item) => item.id === activeId) || null,
    [queue, activeId]
  )

  const addLog = (msg: string) => {
    const ts = new Date().toLocaleTimeString('pt-BR')
    setLogs((prev) => [`[${ts}] ${msg}`, ...prev].slice(0, 120))
  }

  const notify = (msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 3200)
  }

  const createQueueItem = (
    feature: SimpleGeoJSONFeature,
    sourceName: string,
    indexOffset: number
  ): UgmQueueItem => {
    const start = parseInt(batchStartNum || '1', 10)
    const propAddr = extractFeatureAddress(feature.properties)
    const metrics = computeGeometryMetrics(feature)
    const address = propAddr || `${batchAddress} (Área ${indexOffset + 1})`
    const ugmNum = String(start + indexOffset)
    return {
      id: uid('item'),
      ugmNumber: ugmNum,
      ugmYear: batchYear,
      date: batchDate,
      seiProcess: batchSei,
      address,
      sourceName,
      feature,
      metrics,
      author: batchAuthor,
      role: 'Analista de planejamento urbano e infraestrutura/Assessor UGMON',
      reg: batchReg,
      introText: `Trata-se de estudo técnico da área localizada no endereço ${address}, conforme processo SEI ${batchSei}, considerando a poligonal/coordenadas analisadas no portal Monitora/DF.`,
      conclusionText:
        'Com base na série temporal, foram detectadas [N] edificações no último ano analisado, observando-se [descrever eventuais adições, remoções ou manutenção da ocupação ao longo do período], permanecendo assim até a data presente.\nCom relação à identificação das edificações, informa-se que as detecções automáticas constituem aproximações obtidas por análise espectral/morfológica de imagens de satélite (Google Earth Pro) sem precisão cartográfica, devendo ser confirmadas em vistoria de campo. Dado o lapso temporal entre a última imagem disponível e a data do relatório, é possível haver novas edificações em campo.\nRessalta-se que as imagens de satélite utilizadas podem conter deslocamentos e/ou imprecisões geolocacionais. Portanto, é recomendável que essas informações sejam complementadas com dados obtidos em vistoria de campo.',
      analyzed: false,
      interferences: [],
      situationMapDataUrl: '',
      occupancy: [
        { year: 2021, added: 0, removed: 0, total: 0 },
        { year: 2022, added: 0, removed: 0, total: 0 },
        { year: 2023, added: 0, removed: 0, total: 0 },
        { year: 2024, added: 0, removed: 0, total: 0 },
        { year: 2025, added: 0, removed: 0, total: 0 },
      ],
      histImages: [],
    }
  }

  const enqueueFeatures = (items: Array<{ feature: SimpleGeoJSONFeature; sourceName: string }>) => {
    if (items.length === 0) return
    setQueue((prev) => {
      const combinedInputs = [
        ...prev.map((q) => ({ feature: q.feature, sourceName: q.sourceName, existing: q })),
        ...items.map((it) => ({ feature: it.feature, sourceName: it.sourceName, existing: undefined as UgmQueueItem | undefined })),
      ]
      const deduped = deduplicateOverlappingPointsAndPolygons(
        combinedInputs.map(({ feature, sourceName }) => ({ feature, sourceName }))
      )

      const start = parseInt(batchStartNum || '1', 10) || 1
      const nextQueue = deduped.map((entry, idx) => {
        const m = computeGeometryMetrics(entry.feature)
        const prevHit = prev.find(
          (q) =>
            (q.feature.geometry.type !== 'Point') === (entry.feature.geometry.type !== 'Point') &&
            Math.hypot(q.metrics.lon - m.lon, q.metrics.lat - m.lat) < 0.00009
        )
        if (prevHit) {
          const updatedAddr = extractFeatureAddress(entry.feature.properties) || prevHit.address
          return {
            ...prevHit,
            ugmNumber: String(start + idx),
            address: updatedAddr,
            feature: entry.feature,
            metrics: m,
          }
        }
        return createQueueItem(entry.feature, entry.sourceName, idx)
      })
      if (nextQueue.length > 0) {
        setActiveId(nextQueue[nextQueue.length - 1].id)
      }
      return nextQueue
    })
  }

  // Initialize native ArcGIS Enterprise WebMap
  const initArcGIS = async (cfg: PortalSettings) => {
    if (!mapContainerRef.current) return
    runtimeRef.current?.destroy()
    runtimeRef.current = null
    setMapStatus('connecting')
    setMapError('')

    try {
      const runtime = await createUgmMapRuntime(mapContainerRef.current, cfg, (drawnFeature) => {
        enqueueFeatures([{ feature: drawnFeature, sourceName: 'Desenho no WebMap' }])
        notify('Geometria desenhada e adicionada à fila!')
      })
      runtimeRef.current = runtime
      setLayerCount(runtime.operationalLayers.length)
      setMapStatus('ready')
      notify(`WebMap conectado (${runtime.operationalLayers.length} camadas consultáveis).`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao conectar ao Portal ArcGIS Enterprise.'
      setMapError(msg)
      setMapStatus('error')
    }
  }

  const refreshSessionsList = async () => {
    try {
      const list = await listSavedSessions()
      setSavedSessions(list)
    } catch {
      // ignore if IndexedDB blocked
    }
  }

  const buildDefaultSessionName = () => {
    const todayStr = batchDate || new Date().toLocaleDateString('pt-BR')
    if (queue.length === 0) return `${todayStr} — Sessão vazia`
    if (queue.length === 1) return `${todayStr} — UGM ${queue[0].ugmNumber}/${queue[0].ugmYear}`
    const first = queue[0]
    const last = queue[queue.length - 1]
    return `${todayStr} — UGMs ${first.ugmNumber} a ${last.ugmNumber}/${first.ugmYear} (${queue.length} áreas)`
  }

  const openSessionManager = () => {
    setSessionNameInput(buildDefaultSessionName())
    void refreshSessionsList()
    setShowSessionModal(true)
  }

  const handleSaveCurrentSession = async () => {
    if (queue.length === 0) {
      notify('Adicione pelo menos 1 UGM na fila antes de salvar a sessão.')
      return
    }
    setSessionBusy(true)
    try {
      const name = sessionNameInput.trim() || buildDefaultSessionName()
      const first = queue[0]
      const last = queue[queue.length - 1]
      const ugmRange =
        queue.length === 1
          ? `UGM ${first.ugmNumber}/${first.ugmYear}`
          : `UGMs ${first.ugmNumber}–${last.ugmNumber}/${first.ugmYear}`

      const meta = await saveSessionToDb({
        name,
        ugmCount: queue.length,
        ugmRange,
        queue,
        activeId,
        batchStartNum,
        batchYear,
        batchDate,
        batchSei,
        batchAddress,
        batchAuthor,
        batchReg,
        detectMinConf,
        detectMinArea,
        detectMinRect,
        detectMinEdge,
        borderMaskColor,
      })
      await refreshSessionsList()
      notify(`Sessão "${meta.name}" salva (${formatBytesPtBr(meta.sizeBytes)})!`)
    } catch (err) {
      notify(`Erro ao salvar sessão: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSessionBusy(false)
    }
  }

  const applyLoadedSession = (data: SavedSessionPayload) => {
    setBatchStartNum(data.batchStartNum || '1')
    setBatchYear(data.batchYear || String(new Date().getFullYear()))
    setBatchDate(data.batchDate || new Date().toLocaleDateString('pt-BR'))
    setBatchSei(data.batchSei || '')
    setBatchAddress(data.batchAddress || '')
    setBatchAuthor(data.batchAuthor || '')
    setBatchReg(data.batchReg || '')
    setDetectMinConf(data.detectMinConf ?? 0.62)
    setDetectMinArea(data.detectMinArea ?? 32)
    setDetectMinRect(data.detectMinRect ?? 0.44)
    setDetectMinEdge(data.detectMinEdge ?? 0.16)
    setBorderMaskColor((data.borderMaskColor as BorderMaskColor) || 'none')
    setQueue(data.queue || [])
    setActiveId(data.activeId || data.queue?.[0]?.id || null)
    setShowSessionModal(false)
    notify(`Sessão "${data.name}" retomada com ${data.queue?.length || 0} UGM(s)!`)
  }

  const handleLoadSavedSession = async (id: string) => {
    setSessionBusy(true)
    try {
      const data = await loadSessionFromDb(id)
      if (!data) {
        notify('Sessão não encontrada no armazenamento local.')
        return
      }
      applyLoadedSession(data)
    } catch (err) {
      notify(`Erro ao carregar sessão: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSessionBusy(false)
    }
  }

  const handleDeleteSavedSession = async (id: string, name: string) => {
    setSessionBusy(true)
    try {
      await deleteSessionFromDb(id)
      await refreshSessionsList()
      notify(`Sessão "${name}" excluída e espaço liberado!`)
    } finally {
      setSessionBusy(false)
    }
  }

  const handleExportSessionFile = async () => {
    if (queue.length === 0) {
      notify('Adicione pelo menos 1 UGM antes de exportar o backup.')
      return
    }
    setSessionBusy(true)
    try {
      const name = sessionNameInput.trim() || buildDefaultSessionName()
      const first = queue[0]
      const last = queue[queue.length - 1]
      const payload: SavedSessionPayload = {
        id: `backup_${Date.now()}`,
        name,
        savedAt: new Date().toISOString(),
        ugmCount: queue.length,
        ugmRange:
          queue.length === 1
            ? `UGM ${first.ugmNumber}/${first.ugmYear}`
            : `UGMs ${first.ugmNumber}–${last.ugmNumber}/${first.ugmYear}`,
        sizeBytes: 0,
        queue,
        activeId,
        batchStartNum,
        batchYear,
        batchDate,
        batchSei,
        batchAddress,
        batchAuthor,
        batchReg,
        detectMinConf,
        detectMinArea,
        detectMinRect,
        detectMinEdge,
        borderMaskColor,
      }
      const blob = await buildSessionBackupZip(payload)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const safeName = name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48)
      a.download = `sessao_${safeName}.ugm.zip`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 4000)
      notify(`Backup exportado com sucesso (${formatBytesPtBr(blob.size)})!`)
    } catch (err) {
      notify(`Erro ao exportar backup: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSessionBusy(false)
    }
  }

  const handleImportSessionFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    setSessionBusy(true)
    try {
      const parsed = await parseSessionBackupFile(files[0])
      if (!parsed || !Array.isArray(parsed.queue)) {
        notify('Arquivo de backup inválido. Selecione o arquivo .ugm.zip inteiro (sem descompactar).')
        return
      }
      const hasUnresolvedRefs = parsed.queue.some(
        (q) =>
          q.situationMapDataUrl?.startsWith('__img_') ||
          q.histImages?.some((h) => h.dataUrl?.startsWith('__img_') || h.annotatedDataUrl?.startsWith('__img_'))
      )
      if (hasUnresolvedRefs) {
        notify('Atenção: você selecionou o session.json solto! Selecione o arquivo .ugm.zip inteiro (sem descompactar) para carregar as imagens.')
        return
      }
      applyLoadedSession(parsed)
    } catch (err) {
      notify(`Erro ao importar backup: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSessionBusy(false)
    }
  }

  useEffect(() => {
    void refreshSessionsList()
    void initArcGIS(settings)
    return () => {
      runtimeRef.current?.destroy()
      runtimeRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const queueGeomKey = useMemo(
    () => queue.map((q) => `${q.id}:${q.ugmNumber}`).join('|'),
    [queue]
  )

  useEffect(() => {
    if (runtimeRef.current && !isCapturingRef.current) {
      void showQueueOnArcGISView(runtimeRef.current, queue, activeId, false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, queueGeomKey])

  // Auto-sync Tab 1 batch header metadata (UGM number, year, date, SEI, author, reg) to all queue items immediately
  useEffect(() => {
    const start = parseInt(batchStartNum || '1', 10)
    if (Number.isNaN(start)) return
    setQueue((prev) => {
      if (prev.length === 0) return prev
      return prev.map((item, idx) => ({
        ...item,
        ugmNumber: String(start + idx),
        ugmYear: batchYear,
        date: batchDate,
        seiProcess: batchSei,
        author: batchAuthor,
        reg: batchReg,
      }))
    })
  }, [batchStartNum, batchYear, batchDate, batchSei, batchAuthor, batchReg])

  const updateActiveItem = (updater: (item: UgmQueueItem) => UgmQueueItem) => {
    if (!activeId) return
    setQueue((prev) => prev.map((it) => (it.id === activeId ? updater(it) : it)))
  }

  const handleFieldBlur = (
    field: 'ugmNumber' | 'date' | 'seiProcess' | 'address' | 'introText' | 'conclusionText' | 'author' | 'role' | 'reg',
    allowEmpty = false
  ) => (e: React.FocusEvent<HTMLElement>) => {
    const raw = e.currentTarget?.textContent ?? ''
    const val = allowEmpty ? raw : raw.trim()
    updateActiveItem((it) => ({
      ...it,
      [field]: allowEmpty ? val : val || it[field],
    }))
  }

  const handleUploadFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    try {
      const parsed = await parseUploadedGeoFiles(files)
      if (parsed.length === 0) {
        notify('Nenhuma feição válida encontrada nos arquivos enviados.')
        return
      }
      enqueueFeatures(parsed)
      if (parsed.length > 1 && runtimeRef.current) {
        window.setTimeout(() => {
          if (runtimeRef.current) {
            setQueue((cur) => {
              void showQueueOnArcGISView(runtimeRef.current!, cur, cur[cur.length - 1]?.id || null, true)
              return cur
            })
          }
        }, 120)
      }
      notify(`${parsed.length} feição(ões) adicionada(s) à fila e exibidas no mapa.`)
    } catch {
      notify('Erro ao ler arquivo geoespacial. Verifique se é KML, KMZ, GeoJSON ou SHP (.zip).')
    }
  }

  const handleAddCoordinates = () => {
    const lines = coordText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    const batch: Array<{ feature: SimpleGeoJSONFeature; sourceName: string }> = []
    lines.forEach((line, idx) => {
      const nums = line
        .split(/[,;\s]+/)
        .map(Number)
        .filter((n) => !Number.isNaN(n))
      if (nums.length >= 2) {
        let lat = nums[0]
        let lon = nums[1]
        if (coordCrs === 'utm23s') [lat, lon] = utm23sToLatLon(nums[0], nums[1])
        const feature: SimpleGeoJSONFeature =
          coordBuffer > 0
            ? createPointBuffer(lon, lat, coordBuffer, { name: `Coordenada ${idx + 1}` })
            : {
                type: 'Feature',
                properties: { name: `Coordenada ${idx + 1}` },
                geometry: { type: 'Point', coordinates: [lon, lat] },
              }
        batch.push({ feature, sourceName: `Coord (${coordCrs.toUpperCase()})` })
      }
    })
    if (batch.length === 0) {
      notify('Informe pares válidos, ex.: -15.72607, -47.82975')
      return
    }
    enqueueFeatures(batch)
    setCoordText('')
    notify(`${batch.length} coordenada(s) adicionada(s) à fila.`)
  }

  const handleApplySequence = () => {
    const start = parseInt(batchStartNum || '1', 10)
    setQueue((prev) =>
      prev.map((item, idx) => ({
        ...item,
        ugmNumber: String(start + idx),
        ugmYear: batchYear,
        date: batchDate,
        seiProcess: batchSei,
        author: batchAuthor,
        reg: batchReg,
      }))
    )
    notify('Numeração sequencial aplicada a toda a fila.')
  }

  const handleRunBatchInterference = async () => {
    const runtime = runtimeRef.current
    if (!runtime) {
      notify('Conecte ao WebMap da DF Legal antes de rodar a interferência.')
      return
    }
    if (queue.length === 0) {
      notify('Adicione pelo menos uma área ou ponto na fila.')
      return
    }

    setBusyMessage(`Consultando ${runtime.operationalLayers.length} camadas para ${queue.length} item(ns)...`)
    try {
      const updated: UgmQueueItem[] = []
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i]
        setBusyMessage(`Analisando UGM ${item.ugmNumber}/${item.ugmYear} (${i + 1}/${queue.length})...`)
        addLog(`Consultando UGM ${item.ugmNumber}/${item.ugmYear} (${i + 1}/${queue.length})...`)
        const interferences = await runSpatialInterference(runtime, item.feature, addLog)
        addLog(`UGM ${item.ugmNumber}/${item.ugmYear}: ${interferences.length} interferência(s) encontrada(s).`)
        updated.push({ ...item, analyzed: true, interferences })
      }
      setQueue(updated)
      setActiveTab('triage')
      notify(`Análise concluída para ${updated.length} relatório(s)!`)
    } finally {
      setBusyMessage('')
    }
  }

  const handleApplyTriageToBatch = () => {
    if (!activeItem) return
    const allowedLayerIds = new Set(
      activeItem.interferences.filter((i) => i.selected).map((i) => i.layerId)
    )
    setQueue((prev) =>
      prev.map((item) => ({
        ...item,
        interferences: item.interferences.map((inf) => ({
          ...inf,
          selected: allowedLayerIds.has(inf.layerId),
        })),
      }))
    )
    notify('Seleção de camadas aplicada a todos os relatórios da fila.')
  }

  const handleCaptureMaps = async (captureAllBatch: boolean) => {
    const runtime = runtimeRef.current
    if (!runtime) return

    // If capturing the whole batch, automatically apply the active item's deselected layers to every item
    let workingQueue = queue
    if (captureAllBatch && triageScope === 'item' && activeItem && activeItem.analyzed) {
      const deselectedLayerIds = new Set(
        activeItem.interferences.filter((i) => !i.selected).map((i) => i.layerId)
      )
      if (deselectedLayerIds.size > 0) {
        workingQueue = queue.map((qItem) => ({
          ...qItem,
          interferences: qItem.interferences.map((inf) =>
            deselectedLayerIds.has(inf.layerId) ? { ...inf, selected: false } : inf
          ),
        }))
        setQueue(workingQueue)
        addLog(`Filtro da triagem sincronizado automaticamente (${deselectedLayerIds.size} camada(s) desmarcada(s) em todo o lote).`)
      }
    }

    const targets = captureAllBatch ? workingQueue : activeItem ? [activeItem] : []
    if (targets.length === 0) return

    isCapturingRef.current = true
    addLog(`Iniciando captura de mapas para ${targets.length} relatório(s)...`)
    try {
      for (let tIdx = 0; tIdx < targets.length; tIdx++) {
        const item = targets[tIdx]
        try {
          addLog(`Capturando item ${tIdx + 1}/${targets.length}: UGM ${item.ugmNumber}/${item.ugmYear}...`)
          const cap = await captureNativeLayerMaps(
            runtime,
            item,
            (msg) => setBusyMessage(`[${tIdx + 1}/${targets.length}] ${msg}`),
            addLog,
            captureZoom
          )
          // Save incrementally after each item so progress is never lost
          setQueue((prev) =>
            prev.map((qItem) =>
              qItem.id !== item.id
                ? qItem
                : {
                    ...qItem,
                    situationMapDataUrl: cap.situationMapDataUrl,
                    overviewMapDataUrl: cap.overviewMapDataUrl,
                    interferences: qItem.interferences.map((inf) => ({
                      ...inf,
                      mapImageDataUrl: cap.layerImages[inf.id] || inf.mapImageDataUrl,
                    })),
                  }
            )
          )
          addLog(`UGM ${item.ugmNumber}/${item.ugmYear}: ${Object.keys(cap.layerImages).length} mapa(s) capturado(s).`)
        } catch (err) {
          addLog(`Erro ao capturar UGM ${item.ugmNumber}/${item.ugmYear}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (runtimeRef.current) {
        void showQueueOnArcGISView(runtimeRef.current, queue, activeId, false)
      }
      notify(`Mapas oficiais capturados para ${targets.length} relatório(s)!`)
      setActiveTab('report')
    } finally {
      isCapturingRef.current = false
      setBusyMessage('')
    }
  }

  const handleUploadHistImages = async (files: FileList | null) => {
    if (!files || !activeItem) return
    const added: Array<{ year: string; dataUrl: string; fullDataUrl: string; label: string }> = []
    for (const f of Array.from(files)) {
      const match = f.name.match(/20[1-2][0-9]/)
      const year = uploadHistYear === 'auto' ? (match ? match[0] : '2025') : uploadHistYear
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.readAsDataURL(f)
      })
      added.push({ year, dataUrl, fullDataUrl: dataUrl, label: f.name })
    }
    // Attach full prints to active UGM AND share with any other UGM in the queue that has no images yet
    setQueue((prev) =>
      prev.map((it) =>
        it.id === activeId
          ? { ...it, histImages: [...it.histImages, ...added] }
          : it.histImages.length === 0
          ? { ...it, histImages: added.map((a) => ({ ...a })) }
          : it
      )
    )
  }

  const handleAnalyzeConfidenceProfile = async () => {
    if (!activeItem || activeItem.histImages.length === 0) {
      notify('Envie primeiro os prints históricos do Google Earth Pro.')
      return
    }
    setBusyMessage(`Analisando intervalo de confiança ideal em ${activeItem.histImages.length} imagem(ns)...`)
    try {
      const profile = await analyzeConfidenceProfile(
        activeItem.histImages,
        detectMinArea,
        DEFAULT_DETECTION_OPTIONS.maxAreaPx,
        borderMaskColor
      )
      setConfProfile(profile)
      setDetectMinConf(profile.suggestedThreshold)
      notify(`Intervalo ideal calculado: ${profile.recommendedMin.toFixed(2)}–${profile.recommendedMax.toFixed(2)} (sugerido: ${profile.suggestedThreshold.toFixed(2)}).`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao analisar intervalo de confiança.')
    } finally {
      setBusyMessage('')
    }
  }

  const computeGeoPolyMap = (
    summaries: Array<{ polygonIndex: number; cx: number; cy: number; rows: TemporalCountRow[] }>
  ): Record<number, string> => {
    const mapping: Record<number, string> = {}
    if (summaries.length === 0 || queue.length === 0) return mapping
    if (summaries.length === 1) {
      mapping[summaries[0].polygonIndex] = activeId || queue[0].id
      return mapping
    }

    // Isotropic planar coordinates (handles Google Earth Pro camera rotation/tilt automatically!)
    const meanLat = queue.reduce((acc, q) => acc + q.metrics.lat, 0) / queue.length
    const cosLat = Math.cos((meanLat * Math.PI) / 180)
    const normCloud = (pts: Array<[number, number]>) => {
      const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length
      const my = pts.reduce((a, p) => a + p[1], 0) / pts.length
      const centered = pts.map(([x, y]): [number, number] => [x - mx, y - my])
      const rms = Math.sqrt(centered.reduce((a, [x, y]) => a + x * x + y * y, 0) / centered.length) || 1
      return centered.map(([x, y]): [number, number] => [x / rms, y / rms])
    }

    const qNorm = normCloud(queue.map((q) => [q.metrics.lon * cosLat, -q.metrics.lat]))
    const aspect = 1.6

    const solveProcrustes = (subset: typeof summaries) => {
      const pNorm = normCloud(subset.map((p) => [p.cx * aspect, p.cy]))
      let bestCost = Infinity
      let bestPairs: Array<{ qIdx: number; polyIndex: number }> = []

      for (let deg = -60; deg <= 60; deg += 3) {
        const rad = (deg * Math.PI) / 180
        const ca = Math.cos(rad)
        const sa = Math.sin(rad)
        const rotP = pNorm.map(([x, y]): [number, number] => [x * ca - y * sa, x * sa + y * ca])

        const pairs: Array<{ qIdx: number; sIdx: number; dist: number }> = []
        qNorm.forEach(([qx, qy], qIdx) => {
          rotP.forEach(([px, py], sIdx) => {
            pairs.push({ qIdx, sIdx, dist: Math.hypot(qx - px, qy - py) })
          })
        })
        pairs.sort((a, b) => a.dist - b.dist)

        const usedQ = new Set<number>()
        const usedS = new Set<number>()
        const assigned: Array<{ qIdx: number; polyIndex: number }> = []
        let cost = 0
        for (const pair of pairs) {
          if (usedQ.has(pair.qIdx) || usedS.has(pair.sIdx)) continue
          usedQ.add(pair.qIdx)
          usedS.add(pair.sIdx)
          assigned.push({ qIdx: pair.qIdx, polyIndex: subset[pair.sIdx].polygonIndex })
          cost += pair.dist
        }
        if (cost < bestCost) {
          bestCost = cost
          bestPairs = assigned
        }
      }
      return { bestCost, bestPairs }
    }

    // If print has extra cyan outlier objects (e.g. 11 or 12 polygons for 10 UGMs),
    // iteratively drop the outlier whose removal minimizes Procrustes RMS error!
    let working = [...summaries]
    while (working.length > queue.length && working.length <= queue.length + 5) {
      let bestDropIdx = 0
      let bestSubCost = Infinity
      for (let dropIdx = 0; dropIdx < working.length; dropIdx++) {
        const sub = working.filter((_, i) => i !== dropIdx)
        const res = solveProcrustes(sub)
        if (res.bestCost < bestSubCost) {
          bestSubCost = res.bestCost
          bestDropIdx = dropIdx
        }
      }
      working = working.filter((_, i) => i !== bestDropIdx)
    }

    const finalRes = solveProcrustes(working)
    for (const { qIdx, polyIndex } of finalRes.bestPairs) {
      mapping[polyIndex] = queue[qIdx].id
    }
    return mapping
  }

  const distributePolygonsToQueue = async (
    rawPerImg: typeof lastMultiDetectRef.current,
    summaries: Array<{ polygonIndex: number; cx: number; cy: number; rows: TemporalCountRow[] }>,
    confThreshold: number,
    explicitMap?: Record<number, string>
  ): Promise<number> => {
    if (rawPerImg.length === 0 || summaries.length === 0 || queue.length === 0) return 0

    const activeMap = explicitMap || computeGeoPolyMap(summaries)
    const assignedQ = new Map<number, (typeof summaries)[number]>()
    for (const mp of summaries) {
      const targetId = activeMap[mp.polygonIndex]
      if (!targetId) continue
      const qIdx = queue.findIndex((q) => q.id === targetId)
      if (qIdx !== -1 && !assignedQ.has(qIdx)) {
        assignedQ.set(qIdx, mp)
      }
    }

    // 2. Render dedicated CROPPED historical images for EACH UGM showing ONLY its own area!
    const perUgmCropped = new Map<string, UgmQueueItem['histImages']>()
    for (let qIdx = 0; qIdx < queue.length; qIdx++) {
      const qItem = queue[qIdx]
      const polySummary = assignedQ.get(qIdx)
      if (!polySummary) continue
      setBusyMessage(
        `Separando recorte exclusivo para UGM ${qItem.ugmNumber}/${qItem.ugmYear} (Área ${qIdx + 1})...`
      )
      // Fallback polygon from any year where this polygonIndex was detected so NO year is ever dropped!
      const fallbackPoly = rawPerImg
        .map((yr) => yr.polygons.find((p) => p.index === polySummary.polygonIndex))
        .find((p): p is DrawnPolygonRegion => Boolean(p))
      const croppedImgs: UgmQueueItem['histImages'] = []
      for (const yrEntry of rawPerImg) {
        const targetPoly =
          yrEntry.polygons.find((p) => p.index === polySummary.polygonIndex) || fallbackPoly
        if (!targetPoly) continue
        const bInPoly = yrEntry.buildings.filter((b) => b.polygonIndex === polySummary.polygonIndex)
        const row = polySummary.rows.find((r) => String(r.year) === String(yrEntry.img.year))
        const croppedBundle = await renderCroppedPolygonBundle(
          yrEntry.img.dataUrl,
          yrEntry.img.year,
          targetPoly,
          bInPoly,
          confThreshold,
          `UGM ${qItem.ugmNumber}/${qItem.ugmYear} (Área ${qIdx + 1})`,
          row ? { added: row.added, removed: row.removed } : undefined
        )
        croppedImgs.push({
          year: yrEntry.img.year,
          dataUrl: croppedBundle.annotatedDataUrl,
          fullDataUrl: yrEntry.img.fullDataUrl || yrEntry.img.dataUrl,
          annotatedDataUrl: croppedBundle.annotatedDataUrl,
          cleanBgDataUrl: croppedBundle.cleanBgDataUrl,
          autoBoxes: croppedBundle.autoBoxes,
          detectedCount: bInPoly.length,
          label: `UGM_${qItem.ugmNumber}_${yrEntry.img.year}`,
        })
      }
      perUgmCropped.set(qItem.id, croppedImgs)
    }

    setQueue((prev) =>
      prev.map((qItem, idx) => {
        const poly = assignedQ.get(idx)
        if (!poly) return qItem
        const cropped = perUgmCropped.get(qItem.id)
        const lastR = poly.rows[poly.rows.length - 1]
        const startYr = poly.rows[0]?.year ?? 2018
        const endYr = lastR?.year ?? 2026
        const endTotal = lastR?.total ?? 0
        const dynNote = `Com base na série temporal (${startYr}–${endYr}), foram detectadas ${endTotal} edificações no último ano analisado (${endYr}), observando-se [descrever eventuais adições, remoções ou manutenção da ocupação ao longo do período], permanecendo assim até a data presente.\n`
        const methodNote =
          'Com relação à identificação das edificações, informa-se que as detecções automáticas constituem aproximações obtidas por análise espectral/morfológica de imagens de satélite (Google Earth Pro) sem precisão cartográfica, devendo ser confirmadas em vistoria de campo. Dado o lapso temporal entre a última imagem disponível e a data do relatório, é possível haver novas edificações em campo.\n' +
          'Ressalta-se que as imagens de satélite utilizadas podem conter deslocamentos e/ou imprecisões geolocacionais. Portanto, é recomendável que essas informações sejam complementadas com dados obtidos em vistoria de campo.'
        return {
          ...qItem,
          occupancy: poly.rows,
          histImages: cropped && cropped.length > 0 ? cropped : qItem.histImages,
          conclusionText: `${dynNote}${methodNote}`,
        }
      })
    )

    return assignedQ.size
  }

  const handleAutoDetectBuildings = async (overrideConf?: number, overrideMinArea?: number) => {
    const confToUse = typeof overrideConf === 'number' ? overrideConf : detectMinConf
    const areaToUse = typeof overrideMinArea === 'number' ? overrideMinArea : detectMinArea
    if (!activeItem || activeItem.histImages.length === 0) {
      notify('Envie primeiro os prints históricos do Google Earth Pro.')
      return
    }
    setBusyMessage(`Detectando edificações em ${activeItem.histImages.length} imagem(ns)...`)
    try {
      const sortedImgs = [...activeItem.histImages].sort(
        (a, b) => (parseInt(a.year, 10) || 0) - (parseInt(b.year, 10) || 0)
      )
      const rawPerImg: Array<{
        img: (typeof sortedImgs)[number]
        buildings: Awaited<ReturnType<typeof detectBuildingsInImage>>['buildings']
        polygons: Awaited<ReturnType<typeof detectBuildingsInImage>>['polygons']
      }> = []
      const yearlyDetections: Array<{
        year: number
        buildings: Awaited<ReturnType<typeof detectBuildingsInImage>>['buildings']
      }> = []

      let refPolygons: Awaited<ReturnType<typeof detectBuildingsInImage>>['polygons'] | undefined
      for (let i = 0; i < sortedImgs.length; i++) {
        const img = sortedImgs[i]
        setBusyMessage(`MobileSAM Auto — Ano ${img.year} (${i + 1}/${sortedImgs.length})...`)
        const detOpts = {
          minConfidence: confToUse,
          minAreaPx: areaToUse,
          maxAreaPx: DEFAULT_DETECTION_OPTIONS.maxAreaPx,
          minRectangularity: detectMinRect,
          minEdgeContrast: detectMinEdge,
          enabledColors: detectColors,
          borderColor: borderMaskColor,
          referencePolygons: refPolygons,
          singlePolygonMode: sortedImgs.every((im) => im.label.startsWith('UGM_')),
        }
        let res: Awaited<ReturnType<typeof detectBuildingsInImage>>
        try {
          res = await detectBuildingsWithMobileSam(img.dataUrl, img.year, detOpts, (msg) =>
            setBusyMessage(`[${i + 1}/${sortedImgs.length}] ${msg}`)
          )
        } catch (samErr) {
          addLog(`MobileSAM indisponível no automático (${samErr instanceof Error ? samErr.message : String(samErr)}); usando fallback espectral.`)
          res = await detectBuildingsInImage(img.dataUrl, img.year, detOpts)
        }
        if (!refPolygons && res.polygons.length > 0) refPolygons = res.polygons
        rawPerImg.push({ img, buildings: res.buildings, polygons: res.polygons })
        const parsedYear = parseInt(img.year, 10)
        if (!Number.isNaN(parsedYear)) {
          yearlyDetections.push({ year: parsedYear, buildings: res.buildings })
        }
      }

      const temporalRows = computeTemporalChanges(yearlyDetections)

      // Re-render each annotated image with its exact Total + Novas (adições) + Removidas on the banner
      const updatedImages = []
      for (const entry of rawPerImg) {
        const row = temporalRows.find((r) => String(r.year) === String(entry.img.year))
        const annotatedDataUrl = await renderAnnotatedDetectionImage(
          entry.img.dataUrl,
          entry.img.year,
          entry.buildings,
          confToUse,
          row ? { added: row.added, removed: row.removed } : undefined,
          entry.polygons
        )
        const cleanBgDataUrl = await renderCleanBackgroundImage(entry.img.dataUrl, entry.polygons)
        updatedImages.push({
          ...entry.img,
          annotatedDataUrl,
          cleanBgDataUrl,
          autoBoxes: entry.buildings.map((b) => ({
            x: b.x,
            y: b.y,
            w: b.w,
            h: b.h,
            confidence: b.confidence,
            polygon: b.polygon,
          })),
          detectedCount: entry.buildings.length,
        })
      }

      const last = temporalRows[temporalRows.length - 1]
      const prev = temporalRows[temporalRows.length - 2]
      const startYr = temporalRows[0]?.year ?? 2018
      const endYr = last?.year ?? 2026
      const endTotal = last?.total ?? 0
      const dynamicNote = `Com base na série temporal (${startYr}–${endYr}), foram detectadas ${endTotal} edificações no último ano analisado (${endYr}), observando-se [descrever eventuais adições, remoções ou manutenção da ocupação ao longo do período], permanecendo assim até a data presente.\n`
      const methodNote =
        'Com relação à identificação das edificações, informa-se que as detecções automáticas constituem aproximações obtidas por análise espectral/morfológica de imagens de satélite (Google Earth Pro) sem precisão cartográfica, devendo ser confirmadas em vistoria de campo. Dado o lapso temporal entre a última imagem disponível e a data do relatório, é possível haver novas edificações em campo.\n' +
        'Ressalta-se que as imagens de satélite utilizadas podem conter deslocamentos e/ou imprecisões geolocacionais. Portanto, é recomendável que essas informações sejam complementadas com dados obtidos em vistoria de campo.'

      updateActiveItem((it) => ({
        ...it,
        histImages: updatedImages,
        occupancy: temporalRows.length > 0 ? temporalRows : it.occupancy,
        conclusionText: `${dynamicNote}${methodNote}`,
      }))
      const isAlreadyCroppedPerUgm = sortedImgs.every((im) => im.label.startsWith('UGM_'))
      const maxPolyIdx = Math.max(0, ...rawPerImg.flatMap((e) => e.polygons.map((p) => p.index)))
      if (!isAlreadyCroppedPerUgm && maxPolyIdx >= 2) {
        lastMultiDetectRef.current = rawPerImg
        const summaries: Array<{ polygonIndex: number; cx: number; cy: number; rows: TemporalCountRow[] }> = []
        for (let pIdx = 1; pIdx <= maxPolyIdx; pIdx++) {
          const yearlyForPoly = rawPerImg
            .map((e) => ({
              year: parseInt(e.img.year, 10),
              buildings: e.buildings.filter((b) => b.polygonIndex === pIdx),
            }))
            .filter((x) => !Number.isNaN(x.year))
          const refP = refPolygons?.find((p) => p.index === pIdx)
          summaries.push({
            polygonIndex: pIdx,
            cx: refP?.cx ?? 0.5,
            cy: refP?.cy ?? 0.5,
            rows: computeTemporalChanges(yearlyForPoly),
          })
        }
        setMultiPolySummary(summaries)
        const geoMap = computeGeoPolyMap(summaries)
        setPolyUgmMap(geoMap)
        if (queue.length >= 2 && Object.values(geoMap).filter(Boolean).length === queue.length) {
          const assignedCount = await distributePolygonsToQueue(rawPerImg, summaries, confToUse, geoMap)
          notify(`Detecção concluída e ${assignedCount} área(s) recortadas automaticamente — 1 para cada UGM da fila!`)
        } else {
          notify(`Detectados ${summaries.length} polígono(s) no print (${queue.length} UGM na fila). Confira o vínculo Área → UGM abaixo e clique em Distribuir!`)
        }
      } else {
        if (borderMaskColor === 'none') {
          setMultiPolySummary([])
          setPolyUgmMap({})
        }
        notify(`Detecção concluída neste UGM! ${temporalRows.length} ano(s) quantificados (demais UGMs preservados).`)
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro na detecção automática.')
    } finally {
      setBusyMessage('')
    }
  }

  const cropDataUrlByViewport = async (fullUrl: string, vp: CropViewport): Promise<string> => {
    return new Promise((resolve) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        const fw = img.naturalWidth || img.width || 960
        const fh = img.naturalHeight || img.height || 600
        const sx = Math.max(0, Math.round(vp.x * fw))
        const sy = Math.max(0, Math.round(vp.y * fh))
        const sw = Math.max(40, Math.min(fw - sx, Math.round(vp.w * fw)))
        const sh = Math.max(40, Math.min(fh - sy, Math.round(vp.h * fh)))
        const outW = 900
        const outH = 560
        const canvas = document.createElement('canvas')
        canvas.width = outW
        canvas.height = outH
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(fullUrl)
          return
        }
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH)
        resolve(canvas.toDataURL('image/jpeg', 0.92))
      }
      img.onerror = () => resolve(fullUrl)
      img.src = fullUrl
    })
  }

  /**
   * Synchronizes the exact framed viewport (pan + zoom) across ALL years of the active UGM
   * and runs individual building detection on every year simultaneously!
   */
  const handleSyncViewportAndDetect = async (vp: CropViewport, chosenBorder: BorderMaskColor) => {
    if (!activeItem || activeItem.histImages.length === 0) return
    setBusyMessage(`Sincronizando enquadramento em ${activeItem.histImages.length} ano(s) e detectando edificações...`)
    try {
      const sortedImgs = [...activeItem.histImages].sort(
        (a, b) => (parseInt(a.year, 10) || 0) - (parseInt(b.year, 10) || 0)
      )
      const perYearResults: Array<{
        img: (typeof sortedImgs)[number]
        croppedRaw: string
        buildings: Awaited<ReturnType<typeof detectBuildingsInImage>>['buildings']
        polygons: DrawnPolygonRegion[]
      }> = []
      let refPolygons: DrawnPolygonRegion[] | undefined

      for (const img of sortedImgs) {
        const masterSrc = img.fullDataUrl || img.dataUrl
        const croppedRaw = await cropDataUrlByViewport(masterSrc, vp)
        const syncOpts = {
          ...DEFAULT_DETECTION_OPTIONS,
          minConfidence: detectMinConf,
          minAreaPx: detectMinArea,
          minRectangularity: detectMinRect,
          minEdgeContrast: detectMinEdge,
          enabledColors: detectColors,
          borderColor: chosenBorder,
          referencePolygons: refPolygons,
          singlePolygonMode: true,
        }
        let res: Awaited<ReturnType<typeof detectBuildingsInImage>>
        try {
          res = await detectBuildingsWithMobileSam(croppedRaw, img.year, syncOpts, (msg) =>
            setBusyMessage(`Sincronizando ${img.year}: ${msg}`)
          )
        } catch {
          res = await detectBuildingsInImage(croppedRaw, img.year, syncOpts)
        }
        if (!refPolygons && res.polygons.length > 0) refPolygons = res.polygons
        perYearResults.push({ img, croppedRaw, buildings: res.buildings, polygons: res.polygons })
      }

      const yearlyDetections = perYearResults
        .map((e) => ({ year: parseInt(e.img.year, 10), buildings: e.buildings }))
        .filter((x) => !Number.isNaN(x.year))
      const temporalRows = computeTemporalChanges(yearlyDetections)

      const updatedImages = []
      for (const entry of perYearResults) {
        const row = temporalRows.find((r) => String(r.year) === String(entry.img.year))
        const annotatedDataUrl = await renderAnnotatedDetectionImage(
          entry.croppedRaw,
          entry.img.year,
          entry.buildings,
          detectMinConf,
          row ? { added: row.added, removed: row.removed } : undefined,
          entry.polygons
        )
        const cleanBgDataUrl = await renderCleanBackgroundImage(entry.croppedRaw, entry.polygons)
        updatedImages.push({
          ...entry.img,
          dataUrl: entry.croppedRaw,
          fullDataUrl: entry.img.fullDataUrl || entry.img.dataUrl,
          cropViewport: vp,
          annotatedDataUrl,
          cleanBgDataUrl,
          autoBoxes: entry.buildings.map((b) => ({
            x: b.x,
            y: b.y,
            w: b.w,
            h: b.h,
            confidence: b.confidence,
            polygon: b.polygon,
          })),
          manualShapes: [],
          deletedShapeIds: [],
          detectedCount: entry.buildings.length,
          label: `UGM_${activeItem.ugmNumber}_${entry.img.year}`,
        })
      }

      const last = temporalRows[temporalRows.length - 1]
      const startYr = temporalRows[0]?.year ?? 2018
      const endYr = last?.year ?? 2026
      const endTotal = last?.total ?? 0
      const dynamicNote = `Com base na série temporal (${startYr}–${endYr}), foram detectadas ${endTotal} edificações no último ano analisado (${endYr}), observando-se [descrever eventuais adições, remoções ou manutenção da ocupação ao longo do período], permanecendo assim até a data presente.\n`
      const methodNote =
        'Com relação à identificação das edificações, informa-se que as detecções automáticas constituem aproximações obtidas por análise espectral/morfológica de imagens de satélite (Google Earth Pro) sem precisão cartográfica, devendo ser confirmadas em vistoria de campo. Dado o lapso temporal entre a última imagem disponível e a data do relatório, é possível haver novas edificações em campo.\n' +
        'Ressalta-se que as imagens de satélite utilizadas podem conter deslocamentos e/ou imprecisões geolocacionais. Portanto, é recomendável que essas informações sejam complementadas com dados obtidos em vistoria de campo.'

      updateActiveItem((it) => ({
        ...it,
        histImages: updatedImages,
        occupancy: temporalRows.length > 0 ? temporalRows : it.occupancy,
        conclusionText: `${dynamicNote}${methodNote}`,
      }))
      notify(
        `Enquadramento sincronizado nos ${updatedImages.length} anos do UGM ${activeItem.ugmNumber}/${activeItem.ugmYear} e edificações detectadas!`
      )
    } finally {
      setBusyMessage('')
    }
  }

  /**
   * Accumulative Multi-Year Region Detection:
   * Runs high-res MobileSAM ONLY inside the framed zoomed-in viewport (vp) across ALL years
   * of the active UGM, maps detections back to the full polygon canvas, MERGES & DEDUPLICATES
   * them into each year's existing detections (never erasing prior parts or manual edits!),
   * and synchronizes the temporal occupancy table & annotated prints automatically.
   */
  const handleAccumulateViewportDetect = async (
    vp: CropViewport,
    chosenBorder: BorderMaskColor
  ): Promise<{ addedThisYear: number; totalThisYear: number; yearsUpdated: number }> => {
    if (!activeItem || activeItem.histImages.length === 0) {
      return { addedThisYear: 0, totalThisYear: 0, yearsUpdated: 0 }
    }
    const activeYearStr =
      inspectorIdx !== null && activeItem.histImages[inspectorIdx]
        ? String(activeItem.histImages[inspectorIdx].year)
        : String(activeItem.histImages[0].year)

    setBusyMessage(
      `Detectando e acumulando neste recorte em ${activeItem.histImages.length} ano(s)...`
    )
    try {
      const sortedImgs = [...activeItem.histImages].sort(
        (a, b) => (parseInt(a.year, 10) || 0) - (parseInt(b.year, 10) || 0)
      )

      const updatedByYear = new Map<string, (typeof sortedImgs)[number]>()
      const yearlyBuildingsForTemporal: Array<{
        year: number
        buildings: Awaited<ReturnType<typeof detectBuildingsInImage>>['buildings']
        manualCount: number
      }> = []

      let addedThisYear = 0
      let totalThisYear = 0

      for (const img of sortedImgs) {
        const masterSrc = img.fullDataUrl || img.dataUrl
        const loaded = await loadImage(masterSrc)
        const origW = loaded.naturalWidth || loaded.width || 960
        const origH = loaded.naturalHeight || loaded.height || 600
        const targetW = Math.min(960, origW)
        const targetH = Math.round(origH * (targetW / Math.max(1, origW)))

        const existingAuto = img.autoBoxes || []
        const existingManual = img.manualShapes || []
        const manualBoxes = existingManual
          .filter((s) => s.countsAsBuilding && s.points.length >= 2)
          .map((s) => {
            let minX = targetW
            let minY = targetH
            let maxX = 0
            let maxY = 0
            for (const p of s.points) {
              if (p.x < minX) minX = p.x
              if (p.x > maxX) maxX = p.x
              if (p.y < minY) minY = p.y
              if (p.y > maxY) maxY = p.y
            }
            return {
              x: minX,
              y: minY,
              w: Math.max(4, maxX - minX),
              h: Math.max(4, maxY - minY),
              confidence: 0.99,
            }
          })

        const accumOpts = {
          ...DEFAULT_DETECTION_OPTIONS,
          minConfidence: detectMinConf,
          minAreaPx: detectMinArea,
          minRectangularity: detectMinRect,
          minEdgeContrast: detectMinEdge,
          enabledColors: detectColors,
          borderColor: chosenBorder,
          singlePolygonMode: true,
        }

        const newlyFound = await detectBuildingsInRegionWithMobileSam(
          masterSrc,
          vp,
          targetW,
          targetH,
          img.year,
          accumOpts,
          (msg) => setBusyMessage(`Acumulando ${img.year}: ${msg}`),
          [...existingAuto, ...manualBoxes]
        )

        const incomingAuto = newlyFound.map((b) => ({
          x: b.x,
          y: b.y,
          w: b.w,
          h: b.h,
          confidence: b.confidence,
          polygon: b.polygon,
        }))

        const { merged: mergedAuto, addedCount } = mergeAutoBoxesDeduplicated(
          existingAuto,
          incomingAuto
        )
        const manualBuildingCount = existingManual.filter((s) => s.countsAsBuilding).length
        const finalTotal = mergedAuto.length + manualBuildingCount

        if (String(img.year) === activeYearStr) {
          addedThisYear = addedCount
          totalThisYear = finalTotal
        }

        const cleanBgDataUrl =
          img.cleanBgDataUrl || (await renderCleanBackgroundImage(masterSrc, []))
        const annotatedDataUrl = await renderCompositeAnnotatedImage(
          cleanBgDataUrl,
          img.year,
          mergedAuto,
          existingManual,
          img.footerNote || '',
          true
        )

        const updatedEntry = {
          ...img,
          dataUrl: masterSrc,
          fullDataUrl: masterSrc,
          cropViewport: undefined,
          cleanBgDataUrl,
          annotatedDataUrl,
          autoBoxes: mergedAuto,
          detectedCount: finalTotal,
        }
        updatedByYear.set(String(img.year), updatedEntry)

        const yrNum = parseInt(img.year, 10)
        if (!Number.isNaN(yrNum)) {
          yearlyBuildingsForTemporal.push({
            year: yrNum,
            buildings: mergedAuto.map((b) => ({
              cx: (b.x + b.w * 0.5) / Math.max(1, targetW),
              cy: (b.y + b.h * 0.5) / Math.max(1, targetH),
              x: b.x,
              y: b.y,
              w: b.w,
              h: b.h,
              area: Math.round(b.w * b.h),
              rectangularity: 0.8,
              roofType: 'cinza' as const,
              confidence: b.confidence,
              polygon: b.polygon,
            })),
            manualCount: manualBuildingCount,
          })
        }
      }

      const rawTemporal = computeTemporalChanges(
        yearlyBuildingsForTemporal.map((y) => ({ year: y.year, buildings: y.buildings }))
      )
      const manualByYear = new Map(
        yearlyBuildingsForTemporal.map((y) => [y.year, y.manualCount])
      )
      const temporalRows = rawTemporal.map((r) => ({
        ...r,
        total: r.total + (manualByYear.get(r.year) || 0),
      }))

      const nextHist = activeItem.histImages.map(
        (h) => updatedByYear.get(String(h.year)) || h
      )

      updateActiveItem((it) => ({
        ...it,
        histImages: nextHist,
        occupancy: temporalRows.length > 0 ? temporalRows : it.occupancy,
      }))

      notify(
        `+${addedThisYear} edificação(ões) acumulada(s) no ano ${activeYearStr} (Total: ${totalThisYear}) — sincronizado em ${sortedImgs.length} ano(s)!`
      )
      return {
        addedThisYear,
        totalThisYear,
        yearsUpdated: sortedImgs.length,
      }
    } finally {
      setBusyMessage('')
    }
  }

  const handleApplyOccupancyToReport = () => {
    if (!activeItem) return
    setActiveTab('report')
    notify('Tabela de ocupação, prints e gráfico aplicados ao relatório!')
  }

  const handleSavePortalSettings = () => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
    } catch {
      // ignore
    }
    setShowPortalModal(false)
    void initArcGIS(settings)
  }

  const startSketch = (tool: 'polygon' | 'rectangle' | 'point') => {
    if (!runtimeRef.current) {
      notify('Aguarde o carregamento do WebMap.')
      return
    }
    runtimeRef.current.sketch.create(tool)
    notify(`Modo desenho (${tool}) ativo no WebMap.`)
  }

  const groupMeta: Array<{ key: InterferenceGroup; label: string }> = [
    { key: 'fundiaria', label: 'Situação Fundiária' },
    { key: 'urbanistica', label: 'Situação Urbanística' },
    { key: 'ambiental', label: 'Situação Ambiental' },
    { key: 'outras', label: 'Outras Camadas do WebMap' },
  ]

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F6F9]">
      {/* TOP BAR */}
      <header className="bg-[#0F3D5E] text-white border-b border-[#0a2b42] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="bg-white rounded px-1.5 py-1 flex items-center justify-center shrink-0">
            <img src={LOGO_URL} alt="DF Legal" className="h-7 w-auto object-contain" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm sm:text-base font-bold tracking-tight truncate">
                UGMON • UGM Automatizado
              </h1>
              <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold bg-[#0079C1] text-white">
                ArcGIS Enterprise Native
              </span>
            </div>
            <p className="text-[11px] text-slate-300 truncate">
              Secretaria de Estado de Proteção da Ordem Urbanística — DF Legal
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setShowPortalModal(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-[#173C46] hover:bg-[#1e4d59] border border-slate-500/40 transition"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                mapStatus === 'ready'
                  ? 'bg-emerald-400'
                  : mapStatus === 'connecting'
                  ? 'bg-amber-400 animate-pulse'
                  : 'bg-rose-400'
              }`}
            />
            <span>
              {mapStatus === 'ready'
                ? `Portal Conectado (${layerCount} camadas)`
                : mapStatus === 'connecting'
                ? 'Conectando ao Portal...'
                : 'Erro no Portal (Configurar)'}
            </span>
            <Settings2 className="w-3.5 h-3.5 opacity-80" />
          </button>
          <button
            onClick={openSessionManager}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition shadow-sm"
            title="Salvar sessão atual por data/UGM para continuar depois, retomar ou excluir sessões antigas"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Sessões{savedSessions.length > 0 ? ` (${savedSessions.length})` : ''}</span>
          </button>
          <button
            onClick={() => setShowMethodModal(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium bg-white/10 hover:bg-white/20 transition"
            title="Metodologia técnica e referências bibliográficas"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Metodologia</span>
          </button>
          <button
            onClick={() => setShowHelpModal(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium bg-[#0079C1] hover:bg-[#0066a3] transition"
            title="Tutorial passo a passo completo"
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>Tutorial</span>
          </button>
        </div>
      </header>

      {/* WORKSPACE */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
        {/* LEFT: NATIVE ARCGIS WEBMAP */}
        <section className="lg:col-span-6 xl:col-span-7 flex flex-col border-b lg:border-b-0 lg:border-r border-[#DDE3EA] bg-white relative">
          <div className="px-3 py-2 bg-slate-50 border-b border-[#DDE3EA] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-semibold text-slate-600 mr-1">Desenhar no WebMap:</span>
              <button
                onClick={() => startSketch('polygon')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium bg-white border border-slate-300 hover:border-[#0079C1] hover:text-[#0079C1]"
              >
                <Pentagon className="w-3.5 h-3.5" /> Polígono
              </button>
              <button
                onClick={() => startSketch('rectangle')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium bg-white border border-slate-300 hover:border-[#0079C1] hover:text-[#0079C1]"
              >
                <Square className="w-3.5 h-3.5" /> Retângulo
              </button>
              <button
                onClick={() => startSketch('point')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium bg-white border border-slate-300 hover:border-[#0079C1] hover:text-[#0079C1]"
              >
                <MapPin className="w-3.5 h-3.5" /> Ponto
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {queue.length > 1 && (
                <button
                  onClick={() =>
                    runtimeRef.current && void showQueueOnArcGISView(runtimeRef.current, queue, activeId, true)
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium bg-amber-50 text-amber-900 border border-amber-300 hover:bg-amber-100"
                  title="Enquadrar todos os pontos/polígonos da fila no mapa"
                >
                  Ver Todos ({queue.length})
                </button>
              )}
              <button
                onClick={() =>
                  runtimeRef.current && void showQueueOnArcGISView(runtimeRef.current, queue, activeId, false)
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium bg-white border border-slate-300 hover:bg-slate-100"
                title="Centralizar na feição ativa"
              >
                <Crosshair className="w-3.5 h-3.5" /> Centralizar
              </button>
            </div>
          </div>

          <div className="relative flex-1 min-h-[420px] lg:min-h-[640px]">
            <div ref={mapContainerRef} className="w-full h-full min-h-[420px] lg:min-h-[640px]" />

            {mapStatus === 'error' && (
              <div className="absolute inset-0 bg-slate-900/75 flex items-center justify-center p-6 z-20">
                <div className="bg-white rounded-xl max-w-md p-5 shadow-2xl space-y-3 text-xs">
                  <h3 className="font-bold text-sm text-rose-700">Autenticação / Conexão ao Portal Necessária</h3>
                  <p className="text-slate-600">{mapError}</p>
                  <p className="text-slate-500">
                    Confirme que você está na rede/conta da DF Legal e que esta URL está liberada no OAuth Client ID{' '}
                    <code className="bg-slate-100 px-1 rounded">{settings.oauthClientId}</code>.
                  </p>
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={() => setShowPortalModal(true)}
                      className="px-3 py-1.5 rounded bg-slate-100 font-semibold text-slate-700"
                    >
                      Configurar Portal
                    </button>
                    <button
                      onClick={() => void initArcGIS(settings)}
                      className="px-3 py-1.5 rounded bg-[#0079C1] font-semibold text-white"
                    >
                      Tentar Novamente
                    </button>
                  </div>
                </div>
              </div>
            )}

            {busyMessage && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 bg-[#0F3D5E]/95 text-white px-4 py-2 rounded-full text-xs font-medium shadow-lg flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{busyMessage}</span>
              </div>
            )}

            {/* Telemetry Pill */}
            <div className="absolute bottom-3 left-3 z-10 bg-white/95 backdrop-blur border border-slate-200 rounded-lg px-3 py-2 shadow-md text-[11px] space-y-0.5 max-w-xs">
              <div className="font-bold text-[#0F3D5E] flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-red-600 inline-block" />
                <span className="truncate">
                  {activeItem
                    ? `UGM ${activeItem.ugmNumber}/${activeItem.ugmYear} — ${activeItem.sourceName}`
                    : 'Nenhuma feição selecionada'}
                </span>
              </div>
              <div className="text-slate-600 font-mono">
                Coords: {activeItem ? activeItem.metrics.coordsText : '—'}
              </div>
              <div className="text-slate-600">
                {activeItem
                  ? activeItem.metrics.areaHa > 0
                    ? `Área: ${activeItem.metrics.areaHa.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ha`
                    : 'Tipo: Ponto Georreferenciado'
                  : 'Área: —'}
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT: 4-STEP WORKFLOW */}
        <section className="lg:col-span-6 xl:col-span-5 flex flex-col bg-[#F4F6F9] lg:max-h-[calc(100vh-58px)]">
          <nav className="bg-white border-b border-[#DDE3EA] px-2 pt-2 flex items-center gap-1 overflow-x-auto shrink-0">
            {(
              [
                ['input', `1. Entrada & Lote (${queue.length})`],
                ['triage', '2. Triagem'],
                ['history', '3. Ocupação'],
                ['report', '4. Relatório'],
              ] as Array<[TabKey, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setActiveTab(key)}
                className={`px-3 py-2 text-xs font-semibold rounded-t-md border-b-2 whitespace-nowrap transition ${
                  activeTab === key
                    ? 'border-[#0079C1] text-[#0F3D5E] bg-sky-50/60'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
            {/* TAB 1: INPUT & BATCH */}
            {activeTab === 'input' && (
              <>
                <div className="bg-white rounded-lg border border-[#DDE3EA] p-3.5 shadow-sm">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-[#0F3D5E] mb-2 flex items-center gap-1.5">
                    <UploadCloud className="w-4 h-4 text-[#0079C1]" />
                    Importar Arquivos Geoespaciais (Múltiplos ou Multi-feições)
                  </h2>
                  <label className="block border-2 border-dashed border-slate-300 hover:border-[#0079C1] rounded-lg p-3 text-center cursor-pointer bg-slate-50/70 transition">
                    <p className="text-xs font-medium text-slate-700">
                      Arraste ou clique para enviar <strong>KML, KMZ, GeoJSON ou Shapefile (.zip)</strong>
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Cada ponto ou polígono vira automaticamente um relatório independente na fila.
                    </p>
                    <input
                      type="file"
                      multiple
                      accept=".kml,.kmz,.geojson,.json,.zip"
                      className="hidden"
                      onChange={(e) => {
                        void handleUploadFiles(e.target.files)
                        e.target.value = ''
                      }}
                    />
                  </label>

                  <div className="mt-3 pt-3 border-t border-slate-200">
                    <div className="flex items-center justify-between mb-1.5 gap-2">
                      <label className="text-xs font-semibold text-slate-700">
                        Ou digitar coordenadas (1 por linha):
                      </label>
                      <div className="flex items-center gap-1.5">
                        <select
                          value={coordCrs}
                          onChange={(e) => setCoordCrs(e.target.value as 'wgs84' | 'utm23s')}
                          className="text-[11px] border border-slate-300 rounded px-1.5 py-0.5 bg-white"
                        >
                          <option value="wgs84">Lat, Lon (WGS84)</option>
                          <option value="utm23s">UTM 23S (SIRGAS 2000)</option>
                        </select>
                        <select
                          value={coordBuffer}
                          onChange={(e) => setCoordBuffer(Number(e.target.value))}
                          className="text-[11px] border border-slate-300 rounded px-1.5 py-0.5 bg-white"
                        >
                          <option value={0}>Ponto exato</option>
                          <option value={50}>Raio 50 m</option>
                          <option value={100}>Raio 100 m</option>
                        </select>
                      </div>
                    </div>
                    <textarea
                      rows={2}
                      value={coordText}
                      onChange={(e) => setCoordText(e.target.value)}
                      placeholder={'-15.726071, -47.829749\n-15.728500, -47.831200'}
                      className="w-full text-xs font-mono border border-slate-300 rounded p-2 focus:outline-none focus:border-[#0079C1]"
                    />
                    <div className="mt-1.5 flex justify-end">
                      <button
                        onClick={handleAddCoordinates}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded text-xs font-semibold bg-[#0F3D5E] text-white hover:bg-[#173C46]"
                      >
                        <Plus className="w-3.5 h-3.5" /> Adicionar à Fila
                      </button>
                    </div>
                  </div>
                </div>

                {/* Batch Sequential Metadata */}
                <div className="bg-white rounded-lg border border-[#DDE3EA] p-3.5 shadow-sm">
                  <div className="flex items-center justify-between mb-2">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-[#0F3D5E] flex items-center gap-1.5">
                      <Hash className="w-4 h-4 text-[#0079C1]" />
                      Numeração Sequencial & Dados do Lote
                    </h2>
                    <button
                      onClick={handleApplySequence}
                      className="text-[11px] font-semibold text-[#0079C1] hover:underline"
                    >
                      Aplicar a toda a fila
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-500">N.º UGM Inicial</label>
                      <input
                        type="number"
                        value={batchStartNum}
                        onChange={(e) => setBatchStartNum(e.target.value)}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-500">Ano</label>
                      <input
                        value={batchYear}
                        onChange={(e) => setBatchYear(e.target.value)}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-500">Data</label>
                      <input
                        value={batchDate}
                        onChange={(e) => setBatchDate(e.target.value)}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div className="col-span-2 sm:col-span-3">
                      <label className="block text-[10px] font-semibold text-slate-500">Processo SEI</label>
                      <input
                        value={batchSei}
                        onChange={(e) => setBatchSei(e.target.value)}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div className="col-span-2 sm:col-span-3">
                      <label className="block text-[10px] font-semibold text-slate-500">Endereço Base</label>
                      <input
                        value={batchAddress}
                        onChange={(e) => setBatchAddress(e.target.value)}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block text-[10px] font-semibold text-slate-500">Responsável Técnico</label>
                      <input
                        value={batchAuthor}
                        onChange={(e) => setBatchAuthor(e.target.value)}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-500">Matrícula</label>
                      <input
                        value={batchReg}
                        onChange={(e) => setBatchReg(e.target.value)}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </div>
                  </div>
                </div>

                {/* Queue List */}
                <div className="bg-white rounded-lg border border-[#DDE3EA] p-3.5 shadow-sm">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-[#0F3D5E]">
                      Fila de Áreas / Pontos ({queue.length})
                    </h2>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          setQueue([])
                          setActiveId(null)
                        }}
                        className="text-[11px] text-rose-600 hover:underline font-medium"
                      >
                        Limpar
                      </button>
                      <button
                        onClick={() => void handleRunBatchInterference()}
                        disabled={queue.length === 0 || !!busyMessage}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs font-semibold bg-[#00897B] text-white hover:bg-[#007568] disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" /> Rodar Análise em Lote
                      </button>
                    </div>
                  </div>

                  {queue.length === 0 ? (
                    <p className="text-xs text-slate-500 italic py-4 text-center">
                      Desenhe no WebMap, importe arquivos KML/GeoJSON/SHP ou cole coordenadas acima.
                    </p>
                  ) : (
                    <div className="space-y-1.5 max-h-60 overflow-y-auto">
                      {queue.map((item) => {
                        const active = item.id === activeId
                        const selCount = item.interferences.filter((i) => i.selected).length
                        return (
                          <div
                            key={item.id}
                            onClick={() => setActiveId(item.id)}
                            className={`flex items-center justify-between gap-2 p-2 rounded border cursor-pointer transition ${
                              active
                                ? 'bg-sky-50 border-[#0079C1]'
                                : 'bg-slate-50/70 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[#0F3D5E] truncate">
                                UGM {item.ugmNumber}/{item.ugmYear} • {item.address}
                              </div>
                              <div className="text-[10px] text-slate-500 truncate">
                                {item.sourceName} •{' '}
                                {item.metrics.areaHa > 0 ? `${item.metrics.areaHa.toFixed(2)} ha` : 'Ponto'}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {item.analyzed ? (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                                  {selCount} camadas
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-800">
                                  Pendente
                                </span>
                              )}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setQueue((prev) => prev.filter((q) => q.id !== item.id))
                                  if (activeId === item.id) setActiveId(null)
                                }}
                                className="p-1 text-slate-400 hover:text-rose-600"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* TAB 2: TRIAGE */}
            {activeTab === 'triage' && (
              <div className="bg-white rounded-lg border border-[#DDE3EA] p-3.5 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-xs font-bold uppercase tracking-wider text-[#0F3D5E] flex items-center gap-1.5">
                      <Layers className="w-4 h-4 text-[#0079C1]" />
                      Triagem Prévia de Interferências
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Selecione apenas as camadas que devem entrar nos mapas e textos do relatório.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={String(captureZoom)}
                      onChange={(e) =>
                        setCaptureZoom(e.target.value === 'current' ? 'current' : Number(e.target.value))
                      }
                      className="text-[11px] border border-slate-300 rounded px-1.5 py-1 bg-white text-slate-700"
                      title="Nível de zoom para captura dos mapas"
                    >
                      <option value="15">Zoom 15 (Afastado)</option>
                      <option value="16">Zoom 16 (Bairro)</option>
                      <option value="17">Zoom 17 (Padrão)</option>
                      <option value="18">Zoom 18 (Próximo)</option>
                      <option value="19">Zoom 19 (Lote)</option>
                      <option value="current">Usar Zoom do Mapa</option>
                    </select>
                    <button
                      onClick={handleApplyTriageToBatch}
                      className="px-2.5 py-1 rounded text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300"
                    >
                      Aplicar ao Lote
                    </button>
                    <button
                      onClick={() => void handleCaptureMaps(false)}
                      disabled={!activeItem?.analyzed || !!busyMessage}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-[#0079C1] text-white hover:bg-[#0066a3] disabled:opacity-50"
                    >
                      <Camera className="w-3.5 h-3.5" /> Capturar Item
                    </button>
                    {queue.length > 1 && (
                      <button
                        onClick={() => void handleCaptureMaps(true)}
                        disabled={!!busyMessage}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-[#00897B] text-white hover:bg-[#007568] disabled:opacity-50"
                      >
                        <Camera className="w-3.5 h-3.5" /> Capturar Lote
                      </button>
                    )}
                  </div>
                </div>

                {queue.some((q) => q.analyzed) && queue.length > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-sky-50 border border-sky-200 rounded p-2 text-[11px]">
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => setTriageScope('batch')}
                        className={`px-2 py-0.5 rounded font-semibold ${
                          triageScope === 'batch' ? 'bg-[#0F3D5E] text-white' : 'bg-white text-slate-700 border border-slate-300'
                        }`}
                      >
                        Todas do Lote ({queue.length} itens)
                      </button>
                      <button
                        onClick={() => setTriageScope('item')}
                        className={`px-2 py-0.5 rounded font-semibold ${
                          triageScope === 'item' ? 'bg-[#0F3D5E] text-white' : 'bg-white text-slate-700 border border-slate-300'
                        }`}
                      >
                        Só Item Ativo
                      </button>
                    </div>
                    <select
                      value={activeId || ''}
                      onChange={(e) => setActiveId(e.target.value)}
                      className="border border-slate-300 rounded px-2 py-0.5 bg-white text-[11px] max-w-[200px]"
                    >
                      {queue.map((q) => (
                        <option key={q.id} value={q.id}>
                          UGM {q.ugmNumber}/{q.ugmYear} ({q.interferences.filter((i) => i.selected).length} sel.)
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {!activeItem || !activeItem.analyzed ? (
                  <p className="text-xs text-slate-500 italic py-6 text-center">
                    Execute "Rodar Análise em Lote" na Aba 1 para consultar as camadas do WebMap.
                  </p>
                ) : triageScope === 'batch' && queue.length > 1 ? (
                  (() => {
                    // Build consolidated union of ALL layers found across ANY item in the queue!
                    const byLayer = new Map<
                      string,
                      {
                        layerId: string
                        layerName: string
                        group: InterferenceGroup
                        sampleFinding: string
                        hitCount: number
                        selectedCount: number
                      }
                    >()
                    for (const q of queue) {
                      for (const inf of q.interferences) {
                        const existing = byLayer.get(inf.layerId)
                        if (!existing) {
                          byLayer.set(inf.layerId, {
                            layerId: inf.layerId,
                            layerName: inf.layerName,
                            group: inf.group,
                            sampleFinding: inf.findingText,
                            hitCount: 1,
                            selectedCount: inf.selected ? 1 : 0,
                          })
                        } else {
                          existing.hitCount++
                          if (inf.selected) existing.selectedCount++
                        }
                      }
                    }
                    const allLayers = Array.from(byLayer.values())
                    return (
                      <div className="space-y-3">
                        {groupMeta.map((g) => {
                          const list = allLayers
                            .filter((l) => l.group === g.key)
                            .sort((a, b) => a.layerName.localeCompare(b.layerName, 'pt-BR'))
                          if (list.length === 0) return null
                          return (
                            <div key={g.key} className="rounded-lg border border-slate-200 overflow-hidden">
                              <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
                                <span className="text-xs font-bold text-[#0F3D5E]">{g.label}</span>
                                <button
                                  onClick={() => {
                                    const allOn = list.every((l) => l.selectedCount === l.hitCount)
                                    const ids = new Set(list.map((l) => l.layerId))
                                    setQueue((prev) =>
                                      prev.map((q) => ({
                                        ...q,
                                        interferences: q.interferences.map((inf) =>
                                          ids.has(inf.layerId) ? { ...inf, selected: !allOn } : inf
                                        ),
                                      }))
                                    )
                                  }}
                                  className="text-[11px] font-semibold text-[#0079C1] hover:underline"
                                >
                                  Alternar grupo no lote
                                </button>
                              </div>
                              <div className="divide-y divide-slate-100">
                                {list.map((lyr) => {
                                  const checked = lyr.selectedCount > 0
                                  return (
                                    <label
                                      key={lyr.layerId}
                                      className="flex items-start gap-2.5 p-2.5 hover:bg-slate-50 cursor-pointer"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={(e) => {
                                          const val = e.target.checked
                                          setQueue((prev) =>
                                            prev.map((q) => ({
                                              ...q,
                                              interferences: q.interferences.map((inf) =>
                                                inf.layerId === lyr.layerId ? { ...inf, selected: val } : inf
                                              ),
                                            }))
                                          )
                                        }}
                                        className="mt-0.5 rounded text-[#0079C1]"
                                      />
                                      <div className="min-w-0 flex-1">
                                        <div className="text-xs font-semibold text-slate-800 flex items-center justify-between gap-2">
                                          <span>{lyr.layerName}</span>
                                          <span className="px-1.5 py-0.5 rounded bg-sky-100 text-[#0F3D5E] text-[10px] font-bold shrink-0">
                                            em {lyr.hitCount}/{queue.length} pontos
                                          </span>
                                        </div>
                                        <div className="text-[11px] text-slate-500 truncate">{lyr.sampleFinding}</div>
                                      </div>
                                    </label>
                                  )
                                })}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )
                  })()
                ) : activeItem.interferences.length === 0 ? (
                  <p className="text-xs text-slate-600 bg-amber-50 border border-amber-200 rounded p-3">
                    Nenhuma sobreposição encontrada nas {layerCount} camadas consultadas para esta área.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {groupMeta.map((g) => {
                      const list = activeItem.interferences.filter((i) => i.group === g.key)
                      if (list.length === 0) return null
                      return (
                        <div key={g.key} className="rounded-lg border border-slate-200 overflow-hidden">
                          <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
                            <span className="text-xs font-bold text-[#0F3D5E]">{g.label}</span>
                            <button
                              onClick={() => {
                                const allSel = list.every((i) => i.selected)
                                updateActiveItem((it) => ({
                                  ...it,
                                  interferences: it.interferences.map((inf) =>
                                    inf.group === g.key ? { ...inf, selected: !allSel } : inf
                                  ),
                                }))
                              }}
                              className="text-[11px] font-semibold text-[#0079C1] hover:underline"
                            >
                              Alternar grupo
                            </button>
                          </div>
                          <div className="divide-y divide-slate-100">
                            {list.map((inf) => (
                              <label
                                key={inf.id}
                                className="flex items-start gap-2.5 p-2.5 hover:bg-slate-50 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={inf.selected}
                                  onChange={(e) =>
                                    updateActiveItem((it) => ({
                                      ...it,
                                      interferences: it.interferences.map((x) =>
                                        x.id === inf.id ? { ...x, selected: e.target.checked } : x
                                      ),
                                    }))
                                  }
                                  className="mt-0.5 rounded text-[#0079C1]"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                                    <span>{inf.layerName}</span>
                                    {inf.mapImageDataUrl && (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                    )}
                                  </div>
                                  <div className="text-[11px] text-slate-600">{inf.findingText}</div>
                                  <div className="text-[10px] text-slate-400 truncate">{inf.detailText}</div>
                                </div>
                              </label>
                            ))}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: OCCUPANCY HISTORY */}
            {activeTab === 'history' && (
              <div className="bg-white rounded-lg border border-[#DDE3EA] p-3.5 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-[#0F3D5E] flex items-center gap-1.5">
                    <History className="w-4 h-4 text-[#0079C1]" />
                    Histórico de Ocupações (Google Earth Pro)
                  </h2>
                  {queue.length > 1 && (
                    <div className="flex items-center gap-1 bg-sky-50 border border-sky-200 rounded-lg px-2 py-1 text-[11px]">
                      <button
                        onClick={() => {
                          const curI = queue.findIndex((q) => q.id === activeId)
                          if (curI > 0) setActiveId(queue[curI - 1].id)
                        }}
                        disabled={queue.findIndex((q) => q.id === activeId) <= 0}
                        className="px-1.5 py-0.5 rounded bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-40 font-bold"
                        title="UGM anterior"
                      >
                        ←
                      </button>
                      <select
                        value={activeId || ''}
                        onChange={(e) => setActiveId(e.target.value)}
                        className="border border-slate-300 rounded px-1.5 py-0.5 bg-white text-[11px] font-semibold text-[#0F3D5E] max-w-[230px]"
                      >
                        {queue.map((q, qI) => (
                          <option key={q.id} value={q.id}>
                            Área {qI + 1} • UGM {q.ugmNumber}/{q.ugmYear} ({q.histImages.length} img)
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => {
                          const curI = queue.findIndex((q) => q.id === activeId)
                          if (curI >= 0 && curI < queue.length - 1) setActiveId(queue[curI + 1].id)
                        }}
                        disabled={queue.findIndex((q) => q.id === activeId) >= queue.length - 1}
                        className="px-1.5 py-0.5 rounded bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-40 font-bold"
                        title="Próximo UGM"
                      >
                        →
                      </button>
                    </div>
                  )}
                </div>
                {!activeItem ? (
                  <p className="text-xs text-slate-500 italic py-4 text-center">
                    Selecione um item na fila para editar o histórico de edificações.
                  </p>
                ) : (
                  <>
                    <div className="flex items-center gap-2">
                      <label className="text-[11px] font-semibold text-slate-600">Ano padrão:</label>
                      <select
                        value={uploadHistYear}
                        onChange={(e) => setUploadHistYear(e.target.value)}
                        className="text-xs border border-slate-300 rounded px-2 py-0.5 bg-white"
                      >
                        <option value="auto">Detectar do nome (ex.: 2024)</option>
                        {['2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'].map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </div>
                    <label className="block border-2 border-dashed border-slate-300 hover:border-[#0079C1] rounded-lg p-2.5 text-center cursor-pointer bg-slate-50">
                      <p className="text-xs font-medium text-slate-700">
                        Arraste ou clique para enviar prints anuais do Google Earth Pro (.png / .jpg)
                      </p>
                      <input
                        type="file"
                        multiple
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          void handleUploadHistImages(e.target.files)
                          e.target.value = ''
                        }}
                      />
                    </label>

                    {activeItem.histImages.length > 0 && (
                      <>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {activeItem.histImages.map((img, idx) => (
                            <div key={idx} className="border border-slate-200 rounded overflow-hidden bg-slate-900">
                              <img
                                src={img.annotatedDataUrl || img.dataUrl}
                                alt={img.label}
                                onClick={() => {
                                  setInspectorIdx(idx)
                                  
                                }}
                                title="Clique para ampliar e conferir as detecções"
                                className="w-full h-24 object-cover cursor-zoom-in hover:opacity-90"
                              />
                              <div className="bg-black/80 text-white text-[10px] px-1.5 py-1 flex items-center justify-between gap-1">
                                <input
                                  type="text"
                                  value={img.year}
                                  onChange={(e) => {
                                    const val = e.target.value
                                    updateActiveItem((it) => ({
                                      ...it,
                                      histImages: it.histImages.map((h, i) =>
                                        i === idx ? { ...h, year: val } : h
                                      ),
                                    }))
                                  }}
                                  className="w-12 bg-slate-800 text-white text-[10px] px-1 rounded border border-slate-600"
                                  title="Editar ano do print"
                                />
                                {typeof img.detectedCount === 'number' && (
                                  <span className="text-amber-300 font-bold">{img.detectedCount}</span>
                                )}
                                <button
                                  onClick={() =>
                                    updateActiveItem((it) => ({
                                      ...it,
                                      histImages: it.histImages.filter((_, i) => i !== idx),
                                    }))
                                  }
                                  className="text-rose-300 hover:text-white font-bold"
                                >
                                  ×
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>

                        {/* Automatic Building Detection Controls */}
                        <div className="bg-sky-50/80 border border-sky-200 rounded-lg p-2.5 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-bold text-[#0F3D5E] flex items-center gap-1">
                              <Sparkles className="w-3.5 h-3.5 text-[#0079C1]" />
                              Detecção Automática de Edificações (Visão Computacional)
                            </span>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <button
                                onClick={() => void handleAnalyzeConfidenceProfile()}
                                disabled={!!busyMessage}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-[11px] font-semibold bg-white text-[#0F3D5E] border border-[#0079C1] hover:bg-sky-100 disabled:opacity-50"
                                title="Analisa as imagens enviadas e sugere o intervalo ideal de confiança"
                              >
                                Analisar Intervalo Ideal
                              </button>
                              <button
                                onClick={() => void handleAutoDetectBuildings()}
                                disabled={!!busyMessage}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded text-xs font-semibold bg-[#0079C1] text-white hover:bg-[#0066a3] disabled:opacity-50 shadow-sm"
                              >
                                <Sparkles className="w-3.5 h-3.5" /> Detectar Edificações
                              </button>
                            </div>
                          </div>

                          {confProfile && (
                            <div className="bg-white border border-sky-200 rounded p-2 space-y-1.5">
                              <div className="text-[11px] text-[#0F3D5E] font-medium">
                                {confProfile.summary}
                              </div>
                              <div className="grid grid-cols-4 sm:grid-cols-8 gap-1">
                                {confProfile.distribution.map((pt) => {
                                  const isRecommended =
                                    pt.threshold >= confProfile.recommendedMin &&
                                    pt.threshold <= confProfile.recommendedMax
                                  const isActive = Math.abs(detectMinConf - pt.threshold) < 0.015
                                  return (
                                    <button
                                      key={pt.threshold}
                                      onClick={() => {
                                        setDetectMinConf(pt.threshold)
                                        notify(`Confiança mínima ajustada para ≥${pt.threshold.toFixed(2)}. Clique em "Detectar Edificações" quando quiser aplicar.`)
                                      }}
                                      className={`rounded px-1 py-1 text-center border transition text-[10px] ${
                                        isActive
                                          ? 'bg-[#0079C1] text-white border-[#0079C1] font-bold'
                                          : isRecommended
                                          ? 'bg-emerald-50 text-emerald-900 border-emerald-300 hover:bg-emerald-100'
                                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                                      }`}
                                      title={`Média: ${pt.avgCount}/ano (mín ${pt.minCount} – máx ${pt.maxCount}) | Estabilidade: ${pt.stabilityScore}%`}
                                    >
                                      <div>≥{pt.threshold.toFixed(2)}</div>
                                      <div className="font-bold">~{pt.avgCount}</div>
                                    </button>
                                  )
                                })}
                              </div>
                              <div className="pt-1 border-t border-slate-200">
                                <div className="text-[10px] font-bold text-[#0F3D5E] mb-1">
                                  Prévia de Tamanho Mínimo de Pixel (px²) — clique para aplicar:
                                </div>
                                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1">
                                  {confProfile.areaDistribution.map((ap) => {
                                    const isBestArea = ap.minAreaPx === confProfile.suggestedMinArea
                                    const isActiveArea = Math.abs(detectMinArea - ap.minAreaPx) <= 2
                                    return (
                                      <button
                                        key={ap.minAreaPx}
                                        onClick={() => {
                                          setDetectMinArea(ap.minAreaPx)
                                          notify(`Tamanho mínimo ajustado para ≥${ap.minAreaPx} px². Clique em "Detectar Edificações" quando quiser aplicar.`)
                                        }}
                                        className={`rounded px-1 py-1 text-center border transition text-[10px] ${
                                          isActiveArea
                                            ? 'bg-[#0F3D5E] text-white border-[#0F3D5E] font-bold'
                                            : isBestArea
                                            ? 'bg-emerald-50 text-emerald-900 border-emerald-300 hover:bg-emerald-100'
                                            : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                                        }`}
                                        title={`Média: ${ap.avgCount}/ano (mín ${ap.minCount} – máx ${ap.maxCount}) | Estabilidade: ${ap.stabilityScore}%`}
                                      >
                                        <div>≥{ap.minAreaPx} px²</div>
                                        <div className="font-bold">~{ap.avgCount}</div>
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                              <div className="text-[10px] text-slate-500">
                                Verde = recomendado. Clique em qualquer corte para ajustar os controles sem alterar a distribuição; depois clique em Detectar Edificações se quiser recalcular.
                              </div>
                            </div>
                          )}
                          {/* Border Color Mask Selector for Google Earth Pro Polygons */}
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="font-semibold text-[#0F3D5E]">Máscara no Print RGB:</span>
                            {(
                              [
                                ['none', 'Imagem Inteira'],
                                ['yellow', 'Borda Amarela'],
                                ['red', 'Borda Vermelha'],
                                ['cyan', 'Borda Ciano'],
                              ] as Array<[BorderMaskColor, string]>
                            ).map(([val, lbl]) => (
                              <button
                                key={val}
                                onClick={() => setBorderMaskColor(val)}
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold transition ${
                                  borderMaskColor === val
                                    ? 'bg-[#0F3D5E] text-white border-[#0F3D5E]'
                                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>

                          {multiPolySummary.length >= 2 && (
                            <div className="bg-emerald-50 border border-emerald-300 rounded p-2 space-y-1.5 text-[11px]">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-bold text-emerald-900">
                                  {multiPolySummary.length} polígonos isolados detectados no print!
                                </span>
                                <button
                                  onClick={async () => {
                                    if (!activeItem || lastMultiDetectRef.current.length === 0) return
                                    setBusyMessage('Recortando imagens históricas individuais para cada UGM selecionada...')
                                    try {
                                      const count = await distributePolygonsToQueue(
                                        lastMultiDetectRef.current,
                                        multiPolySummary,
                                        detectMinConf,
                                        polyUgmMap
                                      )
                                      notify(`Recortes exclusivos e contagens de ${count} área(s) atribuídos às UGMs!`)
                                    } finally {
                                      setBusyMessage('')
                                    }
                                  }}
                                  className="px-2.5 py-1 rounded bg-[#00897B] text-white text-[10px] font-bold hover:bg-[#007568]"
                                >
                                  Distribuir para a Fila ({Object.values(polyUgmMap).filter(Boolean).length} UGM)
                                </button>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                {[...multiPolySummary]
                                  .sort((a, b) => {
                                    const qa = queue.findIndex((q) => q.id === polyUgmMap[a.polygonIndex])
                                    const qb = queue.findIndex((q) => q.id === polyUgmMap[b.polygonIndex])
                                    if (qa !== -1 && qb !== -1) return qa - qb
                                    if (qa !== -1) return -1
                                    if (qb !== -1) return 1
                                    return a.polygonIndex - b.polygonIndex
                                  })
                                  .map((mp) => {
                                  const last = mp.rows[mp.rows.length - 1]
                                  const mappedId = polyUgmMap[mp.polygonIndex] || ''
                                  const matchedUgmIdx = queue.findIndex((q) => q.id === mappedId)
                                  const displayAreaNum = matchedUgmIdx !== -1 ? matchedUgmIdx + 1 : mp.polygonIndex
                                  return (
                                    <div
                                      key={mp.polygonIndex}
                                      className={`rounded px-2 py-1 text-[10px] flex flex-col gap-1 border transition ${
                                        mappedId && mappedId === activeId
                                          ? 'bg-sky-50 border-[#0079C1] ring-1 ring-[#0079C1]'
                                          : 'bg-white border-emerald-200'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-1">
                                        <div>
                                          <strong>{matchedUgmIdx !== -1 ? `Área ${displayAreaNum}` : `Extra #${mp.polygonIndex}`}:</strong>{' '}
                                          {last ? `Total ${last.total} (+${last.added} / -${last.removed} em ${last.year})` : '—'}
                                        </div>
                                        {mappedId && (
                                          <button
                                            onClick={() => setActiveId(mappedId)}
                                            className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${
                                              mappedId === activeId
                                                ? 'bg-[#0F3D5E] text-white'
                                                : 'bg-sky-100 text-[#0F3D5E] hover:bg-sky-200'
                                            }`}
                                          >
                                            {mappedId === activeId ? 'Ativo' : 'Abrir'}
                                          </button>
                                        )}
                                      </div>
                                      <select
                                        value={mappedId}
                                        onChange={(e) =>
                                          setPolyUgmMap((prev) => ({
                                            ...prev,
                                            [mp.polygonIndex]: e.target.value,
                                          }))
                                        }
                                        className="w-full border border-slate-300 rounded px-1.5 py-0.5 text-[10px] bg-slate-50 text-slate-800"
                                      >
                                        <option value="">— Não atribuir —</option>
                                        {queue.map((q) => (
                                          <option key={q.id} value={q.id}>
                                            UGM {q.ugmNumber}/{q.ugmYear} — {q.address || q.sourceName}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  )
                                })}
                              </div>
                            </div>
                          )}

                          <div className="grid grid-cols-2 gap-3 text-[11px] text-slate-700">
                            <label className="flex flex-col gap-0.5">
                              <span>Confiança mínima: <strong>{detectMinConf.toFixed(2)}</strong></span>
                              <input
                                type="range"
                                min="0.45"
                                max="0.80"
                                step="0.02"
                                value={detectMinConf}
                                onChange={(e) => setDetectMinConf(parseFloat(e.target.value))}
                                className="accent-[#0079C1]"
                              />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span>Tamanho mínimo: <strong>{detectMinArea} px²</strong></span>
                              <input
                                type="range"
                                min="20"
                                max="1200"
                                step="10"
                                value={detectMinArea}
                                onChange={(e) => setDetectMinArea(parseInt(e.target.value, 10))}
                                className="accent-[#0079C1]"
                              />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span>Forma (Retangularidade): <strong>{detectMinRect.toFixed(2)}</strong></span>
                              <input
                                type="range"
                                min="0.35"
                                max="0.75"
                                step="0.02"
                                value={detectMinRect}
                                onChange={(e) => setDetectMinRect(parseFloat(e.target.value))}
                                className="accent-[#0079C1]"
                              />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span>Borda / Contraste: <strong>{detectMinEdge.toFixed(2)}</strong></span>
                              <input
                                type="range"
                                min="0.08"
                                max="0.35"
                                step="0.01"
                                value={detectMinEdge}
                                onChange={(e) => setDetectMinEdge(parseFloat(e.target.value))}
                                className="accent-[#0079C1]"
                              />
                            </label>
                          </div>

                          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-700 pt-0.5">
                            <span className="font-semibold text-[#0F3D5E]">Cores de Telhado:</span>
                            {(
                              [
                                ['branco', 'Branco / Metálico'],
                                ['cinza', 'Cinza / Laje'],
                                ['laranja', 'Laranja / Cerâmica'],
                              ] as Array<[keyof EnabledRoofColors, string]>
                            ).map(([k, lbl]) => (
                              <label key={k} className="inline-flex items-center gap-1 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={detectColors[k]}
                                  onChange={(e) =>
                                    setDetectColors((prev) => ({ ...prev, [k]: e.target.checked }))
                                  }
                                  className="rounded text-[#0079C1]"
                                />
                                <span>{lbl}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      </>
                    )}

                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#0F3D5E]">Tabela de Edificações</span>
                      <button
                        onClick={() =>
                          updateActiveItem((it) => ({
                            ...it,
                            occupancy: [
                              ...it.occupancy,
                              {
                                year: (it.occupancy[it.occupancy.length - 1]?.year || 2025) + 1,
                                added: 0,
                                removed: 0,
                                total: 0,
                              },
                            ],
                          }))
                        }
                        className="text-[11px] font-semibold text-[#0079C1] hover:underline"
                      >
                        + Adicionar Ano
                      </button>
                    </div>

                    <div className="overflow-x-auto border border-slate-200 rounded">
                      <table className="w-full text-xs text-center">
                        <thead className="bg-[#00897B] text-white">
                          <tr>
                            <th className="py-1.5 px-2">Ano</th>
                            <th className="py-1.5 px-2">Novas</th>
                            <th className="py-1.5 px-2">Removidas</th>
                            <th className="py-1.5 px-2">Total</th>
                            <th className="py-1.5 px-1" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 bg-white">
                          {activeItem.occupancy.map((row, idx) => (
                            <tr key={idx}>
                              {(['year', 'added', 'removed', 'total'] as const).map((field) => (
                                <td key={field} className="p-1">
                                  <input
                                    type="number"
                                    value={row[field]}
                                    onChange={(e) => {
                                      const val = parseInt(e.target.value || '0', 10)
                                      updateActiveItem((it) => ({
                                        ...it,
                                        occupancy: it.occupancy.map((r, i) =>
                                          i === idx ? { ...r, [field]: val } : r
                                        ),
                                      }))
                                    }}
                                    className="w-16 text-center border border-slate-200 rounded py-0.5 text-xs"
                                  />
                                </td>
                              ))}
                              <td className="p-1">
                                <button
                                  onClick={() =>
                                    updateActiveItem((it) => ({
                                      ...it,
                                      occupancy: it.occupancy.filter((_, i) => i !== idx),
                                    }))
                                  }
                                  className="text-rose-500 text-xs px-1"
                                >
                                  ×
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Clean SVG Bar Chart */}
                    <div className="border border-slate-200 rounded p-2.5 bg-white">
                      <div className="text-[11px] font-bold text-center text-slate-700 mb-2">
                        Evolução do Número de Edificações por Ano
                      </div>
                      <div className="flex items-end justify-around gap-2 h-36 pt-4 px-2">
                        {activeItem.occupancy.map((row, idx) => {
                          const maxVal = Math.max(1, ...activeItem.occupancy.map((r) => r.total))
                          const pct = Math.round((row.total / maxVal) * 100)
                          const colors = ['#440154', '#3e4989', '#26828e', '#35b779', '#6ece58', '#d99b26']
                          return (
                            <div key={idx} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                              <span className="text-[10px] font-bold text-slate-700">{row.total}</span>
                              <div
                                className="w-full max-w-10 rounded-t transition-all"
                                style={{
                                  height: `${Math.max(4, pct)}%`,
                                  backgroundColor: colors[idx % colors.length],
                                }}
                              />
                              <span className="text-[10px] text-slate-600">{row.year}</span>
                            </div>
                          )
                        })}
                      </div>
                    </div>

                    <div className="flex justify-end pt-1">
                      <button
                        onClick={handleApplyOccupancyToReport}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-xs font-semibold bg-[#00897B] text-white hover:bg-[#007568] shadow-sm"
                      >
                        <CheckCircle2 className="w-4 h-4" /> Aplicar no Relatório
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 4: REPORT PREVIEW & EXPORT */}
            {activeTab === 'report' && (
              <div className="space-y-3.5">
                <div className="bg-white rounded-lg border border-[#DDE3EA] p-3 shadow-sm flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs">
                    <span className="font-bold text-[#0F3D5E]">
                      {activeItem ? `UGM ${activeItem.ugmNumber}/${activeItem.ugmYear}` : 'Nenhum item'}
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      Textos sublinhados são editáveis; camadas são carregadas automaticamente.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      disabled={!activeItem}
                      onClick={async () => {
                        if (!activeItem) return
                        const blob = await buildDocxBlob(activeItem, LOGO_URL)
                        downloadBlob(blob, `UGM_${activeItem.ugmNumber}_${activeItem.ugmYear}.docx`)
                        notify('Word (.docx) exportado!')
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold bg-[#0F3D5E] text-white hover:bg-[#173C46] disabled:opacity-50"
                    >
                      <FileText className="w-3.5 h-3.5" /> Word
                    </button>
                    <button
                      disabled={!activeItem}
                      onClick={async () => {
                        if (!activeItem) return
                        setBusyMessage('Gerando PDF...')
                        try {
                          await exportReportPdf(activeItem, LOGO_URL)
                          notify('PDF exportado com sucesso!')
                        } catch (err) {
                          notify(err instanceof Error ? `Erro ao gerar PDF: ${err.message}` : 'Erro ao gerar PDF.')
                        } finally {
                          setBusyMessage('')
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold bg-rose-700 text-white hover:bg-rose-800 disabled:opacity-50"
                    >
                      <FileDown className="w-3.5 h-3.5" /> PDF
                    </button>
                    <button
                      disabled={!activeItem}
                      onClick={async () => {
                        if (!activeItem) return
                        try {
                          setBusyMessage('Gerando PNG de todas as páginas...')
                          await exportReportPng(activeItem, LOGO_URL)
                          notify('Todas as páginas em PNG foram exportadas!')
                        } catch (err) {
                          notify(err instanceof Error ? `Erro ao gerar PNG: ${err.message}` : 'Erro ao gerar PNG.')
                        } finally {
                          setBusyMessage('')
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold bg-[#0079C1] text-white hover:bg-[#0066a3] disabled:opacity-50"
                    >
                      <ImageIcon className="w-3.5 h-3.5" /> PNGs (Todas)
                    </button>
                    <button
                      disabled={queue.length === 0}
                      onClick={async () => {
                        setBusyMessage(`Empacotando ${queue.length} relatório(s) em Word + PDF + PNG...`)
                        try {
                          await exportBatchDocxZip(queue, LOGO_URL, (msg) => setBusyMessage(msg))
                          notify('Lote completo (DOCX + PDF + PNG) baixado!')
                        } finally {
                          setBusyMessage('')
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-semibold bg-[#00897B] text-white hover:bg-[#007568] disabled:opacity-50"
                    >
                      <Archive className="w-3.5 h-3.5" /> Lote Completo ZIP
                    </button>

                  </div>
                </div>

                {!activeItem ? (
                  <div className="bg-white rounded-lg border border-slate-200 p-8 text-center text-xs text-slate-500">
                    Adicione uma área e rode a análise para visualizar o relatório UGM.
                  </div>
                ) : (
                  <div ref={reportRootRef} className="space-y-4">
                    {/* PÁGINA 1 */}
                    <div className="report-sheet p-3 text-[11px] rounded">
                      <table className="w-full border-collapse border border-black">
                        <tbody>
                          <tr>
                            <td colSpan={2} className="border border-black p-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <img src={LOGO_URL} alt="DF Legal" className="h-9 w-auto object-contain" />
                                  <div className="leading-tight">
                                    <div className="text-[10px]">
                                      Secretaria de Estado de Proteção da Ordem Urbanística do Distrito Federal
                                    </div>
                                    <div className="text-[10px] underline">
                                      Unidade de Geoprocessamento e Monitoramento – UGMON
                                    </div>
                                    <div className="font-bold text-xs mt-0.5">
                                      RELATÓRIO DE CARACTERIZAÇÃO DE ÁREA DE FISCALIZAÇÃO N.º UGM{' '}
                                      <span
                                        contentEditable
                                        suppressContentEditableWarning
                                        onBlur={handleFieldBlur('ugmNumber')}
                                        className="editable-field"
                                      >
                                        {activeItem.ugmNumber}
                                      </span>
                                      /{activeItem.ugmYear}
                                    </div>
                                  </div>
                                </div>
                                <div className="text-right font-bold text-[10px] shrink-0 border-l border-black pl-2">
                                  <div
                                    contentEditable
                                    suppressContentEditableWarning
                                    onBlur={handleFieldBlur('date')}
                                    className="editable-field"
                                  >
                                    {activeItem.date}
                                  </div>
                                  <div
                                    contentEditable
                                    suppressContentEditableWarning
                                    onBlur={handleFieldBlur('seiProcess')}
                                    className="editable-field mt-1"
                                  >
                                    {activeItem.seiProcess}
                                  </div>
                                </div>
                              </div>
                              <div className="mt-1 pt-1 border-t border-slate-300 font-bold text-[11px]">
                                Endereço:{' '}
                                <span
                                  contentEditable
                                  suppressContentEditableWarning
                                  onBlur={handleFieldBlur('address')}
                                  className="editable-field"
                                >
                                  {activeItem.address}
                                </span>
                              </div>
                            </td>
                          </tr>
                          <tr>
                            <td className="border border-black p-2 align-top w-[58%]">
                              <div className="font-bold text-[11px] mb-1 flex flex-wrap items-center justify-between gap-1">
                                <span>MAPA 1: SITUAÇÃO</span>
                                <div className="flex items-center gap-1 font-normal">
                                  <button
                                    disabled={!!busyMessage}
                                    onClick={async () => {
                                      if (!runtimeRef.current || !activeItem) return
                                      const curZ = typeof captureZoom === 'number' ? captureZoom : Math.round(runtimeRef.current.view.zoom || 17)
                                      const nextZ = Math.max(13, curZ - 1)
                                      setCaptureZoom(nextZ)
                                      isCapturingRef.current = true
                                      setBusyMessage(`Afastando Mapa 1 (Zoom ${nextZ})...`)
                                      try {
                                        const url = await recaptureSituationMapOnly(runtimeRef.current, activeItem, nextZ)
                                        updateActiveItem((it) => ({ ...it, situationMapDataUrl: url }))
                                      } finally {
                                        isCapturingRef.current = false
                                        setBusyMessage('')
                                      }
                                    }}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 border border-slate-300 text-[9px] text-slate-700"
                                    title="Afastar zoom do Mapa 1"
                                  >
                                    − Afastar
                                  </button>
                                  <button
                                    disabled={!!busyMessage}
                                    onClick={async () => {
                                      if (!runtimeRef.current || !activeItem) return
                                      const curZ = typeof captureZoom === 'number' ? captureZoom : Math.round(runtimeRef.current.view.zoom || 17)
                                      const nextZ = Math.min(20, curZ + 1)
                                      setCaptureZoom(nextZ)
                                      isCapturingRef.current = true
                                      setBusyMessage(`Aproximando Mapa 1 (Zoom ${nextZ})...`)
                                      try {
                                        const url = await recaptureSituationMapOnly(runtimeRef.current, activeItem, nextZ)
                                        updateActiveItem((it) => ({ ...it, situationMapDataUrl: url }))
                                      } finally {
                                        isCapturingRef.current = false
                                        setBusyMessage('')
                                      }
                                    }}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 border border-slate-300 text-[9px] text-slate-700"
                                    title="Aproximar zoom do Mapa 1"
                                  >
                                    + Aproximar
                                  </button>
                                  <button
                                    disabled={!!busyMessage}
                                    onClick={async () => {
                                      if (!runtimeRef.current || !activeItem) return
                                      isCapturingRef.current = true
                                      setBusyMessage('Recapturando Mapa 1 com enquadramento atual do mapa...')
                                      try {
                                        const url = await recaptureSituationMapOnly(runtimeRef.current, activeItem, 'current')
                                        updateActiveItem((it) => ({ ...it, situationMapDataUrl: url }))
                                      } finally {
                                        isCapturingRef.current = false
                                        setBusyMessage('')
                                      }
                                    }}
                                    className="px-1.5 py-0.5 rounded bg-sky-100 hover:bg-sky-200 border border-sky-300 text-[9px] text-[#0F3D5E] font-semibold"
                                    title="Usar o enquadramento/zoom atual do mapa à esquerda"
                                  >
                                    Usar Vista Atual
                                  </button>
                                  {activeItem.situationMapDataUrl && (
                                    <button
                                      onClick={() => setMapEditorTarget({ kind: 'situation' })}
                                      className="px-1.5 py-0.5 rounded bg-emerald-100 hover:bg-emerald-200 border border-emerald-300 text-[9px] text-emerald-900 font-semibold"
                                      title="Desenhar formas, setas, rótulos ou anotações no Mapa 1"
                                    >
                                      Editar / Desenhar
                                    </button>
                                  )}
                                </div>
                              </div>
                              <div className="border border-slate-300 bg-slate-100 aspect-[1120/690] w-full flex items-center justify-center overflow-hidden mb-2">
                                {activeItem.situationMapDataUrl ? (
                                  <img
                                    src={activeItem.situationMapDataUrl}
                                    alt="Mapa 1 Situação"
                                    className="w-full h-full object-contain"
                                  />
                                ) : (
                                  <span className="text-[10px] text-slate-500 p-4 text-center">
                                    Clique em <strong>Capturar Item</strong> na Aba 2 para gerar o Mapa 1 diretamente do WebMap.
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] space-y-0.5">
                                <div>
                                  Área de Monitoramento:{' '}
                                  <strong>
                                    {activeItem.metrics.areaHa > 0
                                      ? `${activeItem.metrics.areaHa.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ha`
                                      : 'Ponto'}
                                  </strong>
                                </div>
                                <div>
                                  Coordenadas: <span className="font-mono">{activeItem.metrics.coordsText}</span>
                                </div>
                              </div>
                            </td>
                            <td className="border border-black p-2 align-top w-[42%] space-y-2">
                              {groupMeta.filter((g) => g.key !== 'outras' || activeItem.interferences.some((i) => i.group === 'outras' && i.selected)).map((g) => {
                                const list = activeItem.interferences.filter(
                                  (i) => i.group === g.key && i.selected
                                )
                                return (
                                  <div key={g.key} className="locked-layer-badge p-1.5 rounded-r">
                                    <div className="font-bold text-[10px] uppercase">{g.label}:</div>
                                    <ul className="list-disc pl-3.5 text-[10px] space-y-0.5">
                                      {list.length > 0 ? (
                                        list.map((i) => <li key={i.id}>{i.findingText}</li>)
                                      ) : (
                                        <li className="italic text-slate-500">Sem interferência selecionada.</li>
                                      )}
                                    </ul>
                                  </div>
                                )
                              })}
                              <div>
                                <div className="font-bold text-[10px] mb-1">PERFIL DA OCUPAÇÃO:</div>
                                <table className="w-full border-collapse border border-slate-400 text-[9px] text-center">
                                  <thead className="bg-[#00897B] text-white">
                                    <tr>
                                      <th className="border border-slate-300 px-1">Ano</th>
                                      <th className="border border-slate-300 px-1">Novas</th>
                                      <th className="border border-slate-300 px-1">Remov.</th>
                                      <th className="border border-slate-300 px-1">Total</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {activeItem.occupancy.map((r, i) => (
                                      <tr key={i}>
                                        <td className="border border-slate-300 px-1">{r.year}</td>
                                        <td className="border border-slate-300 px-1">{r.added}</td>
                                        <td className="border border-slate-300 px-1">{r.removed}</td>
                                        <td className="border border-slate-300 px-1 font-bold">{r.total}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                      <div className="text-center text-[9px] text-slate-600 mt-1.5">
                        Relatório UGM nº {activeItem.ugmNumber}/{activeItem.ugmYear} – Pág. 1
                      </div>
                    </div>

                    {/* MAPAS INDIVIDUAIS (ORDEM OFICIAL: FUNDIÁRIA → URBANÍSTICA → AMBIENTAL) */}
                    {sortInterferencesOfficial(activeItem.interferences.filter((i) => i.selected)).map((inf, idx) => {
                      const grpTitle =
                        inf.group === 'fundiaria'
                          ? 'SITUAÇÃO FUNDIÁRIA'
                          : inf.group === 'urbanistica'
                          ? 'SITUAÇÃO URBANÍSTICA'
                          : inf.group === 'ambiental'
                          ? 'SITUAÇÃO AMBIENTAL'
                          : 'OUTRA CAMADA'
                      return (
                        <div key={inf.id} className="report-sheet p-3 text-[11px] rounded">
                          <div className="border border-black">
                            <div className="bg-[#BDD7EE] border-b border-black px-2 py-1 font-bold text-[11px] flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex-1 min-w-[220px]">
                                <span>MAPA {idx + 2} - {grpTitle}: </span>
                                <span
                                  contentEditable
                                  suppressContentEditableWarning
                                  onBlur={(e) => {
                                    const txt = (e.currentTarget.textContent || '').trim()
                                    if (!txt) return
                                    updateActiveItem((it) => ({
                                      ...it,
                                      interferences: it.interferences.map((x) =>
                                        x.id === inf.id ? { ...x, findingText: txt } : x
                                      ),
                                    }))
                                  }}
                                  className="underline decoration-dotted decoration-slate-600/60 cursor-text px-0.5 rounded hover:bg-white/40"
                                  title="Clique para editar o título deste mapa (atualiza também na página 1, Word e PDF)"
                                >
                                  {inf.findingText}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1 shrink-0 font-normal">
                                <button
                                  disabled={!!busyMessage || mapStatus !== 'ready'}
                                  onClick={() =>
                                    setActiveInteractiveInfId((cur) => (cur === inf.id ? null : inf.id))
                                  }
                                  className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${
                                    activeInteractiveInfId === inf.id
                                      ? 'bg-indigo-700 text-white border-indigo-900'
                                      : 'bg-indigo-100 hover:bg-indigo-200 text-indigo-950 border-indigo-400'
                                  }`}
                                  title="Abrir mapa interativo direto neste quadro (mover, dar zoom e ferramenta de identificação)"
                                >
                                  {activeInteractiveInfId === inf.id ? 'Fechar Interativo' : 'Mapa Interativo'}
                                </button>
                                <button
                                  disabled={!!busyMessage || mapStatus !== 'ready'}
                                  onClick={async () => {
                                    if (!runtimeRef.current || !activeItem) return
                                    isCapturingRef.current = true
                                    setBusyMessage(`Recalculando classes/proporções de ${inf.layerName}...`)
                                    try {
                                      const refreshed = await refreshInterferenceClasses(
                                        runtimeRef.current,
                                        activeItem,
                                        inf
                                      )
                                      if (!refreshed) {
                                        notify(`Não foi possível atualizar classes de "${inf.layerName}".`)
                                        return
                                      }
                                      const mergedInf: InterferenceResult = { ...inf, ...refreshed }
                                      const newUrl = await recaptureSingleInterferenceMap(
                                        runtimeRef.current,
                                        activeItem,
                                        mergedInf
                                      )
                                      updateActiveItem((it) => ({
                                        ...it,
                                        interferences: it.interferences.map((x) =>
                                          x.id === inf.id
                                            ? { ...x, ...refreshed, mapImageDataUrl: newUrl }
                                            : x
                                        ),
                                      }))
                                      notify(`Classes, proporções e legenda de "${inf.layerName}" atualizadas!`)
                                    } finally {
                                      isCapturingRef.current = false
                                      setBusyMessage('')
                                    }
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-violet-100 hover:bg-violet-200 border border-violet-400 text-[9px] text-violet-950 font-semibold"
                                  title="Recalcula todas as classes sobrepostas (maior e menor proporção) e atualiza a legenda"
                                >
                                  Atualizar Classes
                                </button>
                                <button
                                  disabled={!!busyMessage}
                                  onClick={async () => {
                                    if (!runtimeRef.current || !activeItem) return
                                    const ok = await isolateInterferenceLayerLive(runtimeRef.current, activeItem, inf)
                                    if (ok) {
                                      notify(`Camada "${inf.layerName}" aberta ao vivo no mapa à esquerda — arraste/dê zoom e clique em "Usar Vista Atual".`)
                                    }
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-sky-100 hover:bg-sky-200 border border-sky-400 text-[9px] text-[#0F3D5E] font-semibold"
                                  title="Ativa só esta camada ao vivo no mapa à esquerda para você mover e dar zoom livremente"
                                >
                                  Ver ao Vivo
                                </button>
                                <button
                                  disabled={!!busyMessage}
                                  onClick={async () => {
                                    if (!runtimeRef.current || !activeItem) return
                                    isCapturingRef.current = true
                                    setBusyMessage(`Afastando zoom em ${inf.layerName}...`)
                                    try {
                                      const newUrl = await recaptureInterferenceDynamic(
                                        runtimeRef.current,
                                        activeItem,
                                        inf,
                                        'zoom-out'
                                      )
                                      updateActiveItem((it) => ({
                                        ...it,
                                        interferences: it.interferences.map((x) =>
                                          x.id === inf.id ? { ...x, mapImageDataUrl: newUrl } : x
                                        ),
                                      }))
                                    } finally {
                                      isCapturingRef.current = false
                                      setBusyMessage('')
                                    }
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-white/90 hover:bg-white border border-slate-400 text-[9px] text-slate-800 font-semibold"
                                  title="Afastar zoom desta camada e atualizar captura"
                                >
                                  − Zoom
                                </button>
                                <button
                                  disabled={!!busyMessage}
                                  onClick={async () => {
                                    if (!runtimeRef.current || !activeItem) return
                                    isCapturingRef.current = true
                                    setBusyMessage(`Aproximando zoom em ${inf.layerName}...`)
                                    try {
                                      const newUrl = await recaptureInterferenceDynamic(
                                        runtimeRef.current,
                                        activeItem,
                                        inf,
                                        'zoom-in'
                                      )
                                      updateActiveItem((it) => ({
                                        ...it,
                                        interferences: it.interferences.map((x) =>
                                          x.id === inf.id ? { ...x, mapImageDataUrl: newUrl } : x
                                        ),
                                      }))
                                    } finally {
                                      isCapturingRef.current = false
                                      setBusyMessage('')
                                    }
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-white/90 hover:bg-white border border-slate-400 text-[9px] text-slate-800 font-semibold"
                                  title="Aproximar zoom desta camada e atualizar captura"
                                >
                                  + Zoom
                                </button>
                                <button
                                  disabled={!!busyMessage}
                                  onClick={async () => {
                                    if (!runtimeRef.current || !activeItem) return
                                    isCapturingRef.current = true
                                    setBusyMessage(`Enquadrando poligonal inteira de ${inf.layerName}...`)
                                    try {
                                      const newUrl = await recaptureInterferenceDynamic(
                                        runtimeRef.current,
                                        activeItem,
                                        inf,
                                        'fit-layer'
                                      )
                                      updateActiveItem((it) => ({
                                        ...it,
                                        interferences: it.interferences.map((x) =>
                                          x.id === inf.id ? { ...x, mapImageDataUrl: newUrl } : x
                                        ),
                                      }))
                                      notify(`Poligonal inteira de "${inf.layerName}" enquadrada!`)
                                    } finally {
                                      isCapturingRef.current = false
                                      setBusyMessage('')
                                    }
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-amber-100 hover:bg-amber-200 border border-amber-400 text-[9px] text-amber-950 font-semibold"
                                  title="Afasta automaticamente para mostrar a poligonal inteira da camada (ex.: Ação Judicial, ARIS, APA)"
                                >
                                  Enquadrar Camada
                                </button>
                                <button
                                  disabled={!!busyMessage}
                                  onClick={async () => {
                                    if (!runtimeRef.current || !activeItem) return
                                    isCapturingRef.current = true
                                    setBusyMessage(`Recapturando ${inf.layerName} com a vista atual do mapa...`)
                                    try {
                                      const newUrl = await recaptureSingleInterferenceMap(
                                        runtimeRef.current,
                                        activeItem,
                                        inf
                                      )
                                      updateActiveItem((it) => ({
                                        ...it,
                                        interferences: it.interferences.map((x) =>
                                          x.id === inf.id ? { ...x, mapImageDataUrl: newUrl } : x
                                        ),
                                      }))
                                      notify(`Mapa "${inf.layerName}" atualizado com a vista atual!`)
                                    } finally {
                                      isCapturingRef.current = false
                                      setBusyMessage('')
                                    }
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-white/90 hover:bg-white border border-slate-400 text-[9px] text-[#0F3D5E] font-semibold"
                                  title="Captura a vista exata que você enquadrou no mapa à esquerda"
                                >
                                  Usar Vista Atual
                                </button>
                                {inf.mapImageDataUrl && (
                                  <button
                                    onClick={() => setMapEditorTarget({ kind: 'interference', infId: inf.id })}
                                    className="px-1.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-700 text-[9px] text-white font-semibold"
                                    title="Desenhar formas, setas, rótulos ou observações sobre este mapa"
                                  >
                                    Editar / Desenhar
                                  </button>
                                )}
                                <button
                                  onClick={() =>
                                    updateActiveItem((it) => ({
                                      ...it,
                                      interferences: it.interferences.map((x) =>
                                        x.id === inf.id ? { ...x, selected: false } : x
                                      ),
                                    }))
                                  }
                                  className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-[9px] text-white font-bold"
                                  title="Ocultar este mapa do relatório"
                                >
                                  ×
                                </button>
                              </div>
                            </div>
                            <div className="p-2">
                              <div className="aspect-[1080/660] w-full bg-slate-100 border border-slate-300 flex items-center justify-center overflow-hidden relative">
                                {activeInteractiveInfId === inf.id && runtimeRef.current && activeItem ? (
                                  <InlineInterferenceMapFrame
                                    runtime={runtimeRef.current}
                                    item={activeItem}
                                    inf={inf}
                                    onSaveCapture={(newUrl, refreshed) => {
                                      updateActiveItem((it) => ({
                                        ...it,
                                        interferences: it.interferences.map((x) =>
                                          x.id === inf.id
                                            ? {
                                                ...x,
                                                ...(refreshed || {}),
                                                mapImageDataUrl: newUrl,
                                              }
                                            : x
                                        ),
                                      }))
                                      setActiveInteractiveInfId(null)
                                      notify(`Captura interativa de "${inf.layerName}" salva no relatório!`)
                                    }}
                                    onClose={() => setActiveInteractiveInfId(null)}
                                  />
                                ) : inf.mapImageDataUrl ? (
                                  <img
                                    src={inf.mapImageDataUrl}
                                    alt={inf.layerName}
                                    className="w-full h-full object-contain"
                                  />
                                ) : (
                                  <span className="text-[10px] text-slate-500">
                                    Aguardando captura do portal Monitora/DF.
                                  </span>
                                )}
                              </div>
                              <div className="text-center text-[10px] mt-1.5">
                                Fonte:{' '}
                                <span
                                  contentEditable
                                  suppressContentEditableWarning
                                  onBlur={(e) => {
                                    const txt = (e.currentTarget.textContent || '').trim()
                                    if (!txt) return
                                    updateActiveItem((it) => ({
                                      ...it,
                                      interferences: it.interferences.map((x) =>
                                        x.id === inf.id ? { ...x, source: txt } : x
                                      ),
                                    }))
                                  }}
                                  className="underline decoration-dotted cursor-text"
                                >
                                  {inf.source}
                                </span>
                                . Acessado em {activeItem.date}
                              </div>
                            </div>
                          </div>
                          <div className="text-center text-[9px] text-slate-600 mt-1.5">
                            Relatório UGM nº {activeItem.ugmNumber}/{activeItem.ugmYear} – Pág. {idx + 2}
                          </div>
                        </div>
                      )
                    })}

                    {/* HISTÓRICO DE OCUPAÇÃO (GOOGLE EARTH PRO) — SEM GRÁFICO, COM ADIÇÕES E REMOÇÕES EM CADA IMAGEM */}
                    <div className="report-sheet p-3 text-[11px] rounded space-y-2.5">
                      <div className="bg-[#BDD7EE] border border-black px-2 py-1 font-bold flex items-center justify-between">
                        <span>MAPAS HISTÓRICOS DE OCUPAÇÃO (Google Earth Pro)</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => setActiveTab('history')}
                            className="bg-white text-[#0F3D5E] border border-[#0F3D5E]/30 px-2 py-0.5 rounded text-[10px] font-semibold hover:bg-slate-100"
                          >
                            Editar / Detectar
                          </button>
                          <label className="cursor-pointer bg-[#0F3D5E] text-white px-2 py-0.5 rounded text-[10px] font-semibold hover:bg-[#173C46]">
                            + Anexar / Arrastar Prints
                            <input
                              type="file"
                              multiple
                              accept="image/*"
                              className="hidden"
                              onChange={(e) => {
                                void handleUploadHistImages(e.target.files)
                                e.target.value = ''
                              }}
                            />
                          </label>
                        </div>
                      </div>

                      {activeItem.histImages.length === 0 ? (
                        <label
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault()
                            void handleUploadHistImages(e.dataTransfer.files)
                          }}
                          className="block border-2 border-dashed border-slate-300 hover:border-[#0079C1] rounded p-4 text-center cursor-pointer bg-slate-50 text-slate-600"
                        >
                          Arraste aqui os prints anuais do <strong>Google Earth Pro</strong> (ou clique para selecionar). Eles entram automaticamente no Word e no PDF.
                          <input
                            type="file"
                            multiple
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              void handleUploadHistImages(e.target.files)
                              e.target.value = ''
                            }}
                          />
                        </label>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {[...activeItem.histImages]
                            .sort((a, b) => (parseInt(a.year, 10) || 0) - (parseInt(b.year, 10) || 0))
                            .map((img, idx) => {
                              const row = activeItem.occupancy.find((r) => String(r.year) === String(img.year))
                              const origIdx = activeItem.histImages.indexOf(img)
                              return (
                                <div key={idx} className="border border-black">
                                  <div className="bg-[#BDD7EE] border-b border-black px-2 py-1 font-bold text-[10px] flex justify-between items-center gap-1">
                                    <span>
                                      ANO: {img.year}
                                      {row
                                        ? ` — Total: ${row.total} | +${row.added} Novas | -${row.removed} Remov.`
                                        : ''}
                                    </span>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        onClick={() => {
                                          setInspectorIdx(origIdx >= 0 ? origIdx : idx)
                                          
                                        }}
                                        className="bg-white/90 text-[#0F3D5E] px-1.5 py-0.5 rounded text-[9px] font-semibold"
                                      >
                                        Ampliar
                                      </button>
                                      <button
                                        onClick={() =>
                                          updateActiveItem((it) => ({
                                            ...it,
                                            histImages: it.histImages.filter((h) => h !== img),
                                          }))
                                        }
                                        className="text-rose-700 font-bold"
                                        title="Remover print"
                                      >
                                        ×
                                      </button>
                                    </div>
                                  </div>
                                  <img
                                    src={img.annotatedDataUrl || img.dataUrl}
                                    alt={img.label}
                                    onClick={() => {
                                      setInspectorIdx(origIdx >= 0 ? origIdx : idx)
                                      
                                    }}
                                    className="w-full h-48 object-contain bg-black cursor-zoom-in"
                                  />
                                </div>
                              )
                            })}
                        </div>
                      )}
                    </div>

                    {/* OBSERVAÇÕES (COM QUADRO RESUMO EM TABELA + TABELA DE EDIFICAÇÕES + GRÁFICO TOTAL/ADIÇÕES/REMOÇÕES) */}
                    <div className="report-sheet p-4 text-[11px] rounded space-y-3">
                      <div className="border border-black">
                        <div className="bg-[#BDD7EE] border-b border-black px-2 py-1 font-bold">OBSERVAÇÕES:</div>
                        <div className="p-3 space-y-3 leading-relaxed">
                          <p
                            contentEditable
                            suppressContentEditableWarning
                            onBlur={handleFieldBlur('introText', true)}
                            className="editable-field"
                          >
                            {activeItem.introText}
                          </p>

                          {/* Quadro Resumo das Situações em Tabela */}
                          <table className="w-full border-collapse border border-slate-500 text-[10px]">
                            <tbody>
                              {groupMeta.filter((g) => g.key !== 'outras' || activeItem.interferences.some((i) => i.group === 'outras' && i.selected)).map((g) => {
                                const list = activeItem.interferences.filter(
                                  (i) => i.group === g.key && i.selected
                                )
                                return (
                                  <tr key={g.key}>
                                    <td className="border border-slate-500 bg-[#E8F1F8] font-bold text-[#0F3D5E] p-1.5 w-36 align-top">
                                      {g.label}
                                    </td>
                                    <td className="border border-slate-500 p-1.5 align-top">
                                      <ul className="list-disc pl-4 space-y-0.5">
                                        {list.length > 0 ? (
                                          list.map((i) => <li key={i.id}>{i.findingText}</li>)
                                        ) : (
                                          <li className="italic text-slate-500">Sem interferência selecionada.</li>
                                        )}
                                      </ul>
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>

                          {/* Quantitativo de Edificações (Tabela + Gráfico Agrupado: Total, Adições e Remoções) */}
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start pt-1">
                            <div className="md:col-span-5">
                              <div className="font-bold text-[10px] text-[#0F3D5E] mb-1">
                                Tabela Resumo da Evolução das Edificações
                              </div>
                              <table className="w-full border-collapse border border-slate-400 text-[10px] text-center">
                                <thead className="bg-[#00897B] text-white">
                                  <tr>
                                    <th className="border border-slate-300 px-1 py-1">Ano</th>
                                    <th className="border border-slate-300 px-1 py-1">Adições</th>
                                    <th className="border border-slate-300 px-1 py-1">Remoções</th>
                                    <th className="border border-slate-300 px-1 py-1">Total</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {activeItem.occupancy.map((r, i) => (
                                    <tr key={i}>
                                      <td className="border border-slate-300 px-1 py-0.5 font-semibold">{r.year}</td>
                                      <td className="border border-slate-300 px-1 py-0.5 text-emerald-700 font-semibold">+{r.added}</td>
                                      <td className="border border-slate-300 px-1 py-0.5 text-rose-700 font-semibold">-{r.removed}</td>
                                      <td className="border border-slate-300 px-1 py-0.5 font-bold">{r.total}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                            <div className="md:col-span-7 border border-slate-300 rounded p-1.5 bg-white">
                              <img
                                src={renderOccupancyChartDataUrl(activeItem)}
                                alt="Gráfico Total, Adições e Remoções"
                                className="w-full h-auto object-contain"
                              />
                            </div>
                          </div>

                          <p
                            contentEditable
                            suppressContentEditableWarning
                            onBlur={handleFieldBlur('conclusionText', true)}
                            className="editable-field whitespace-pre-line"
                          >
                            {activeItem.conclusionText}
                          </p>
                        </div>
                      </div>
                      <div className="text-center pt-2">
                        <div>Em {activeItem.date}</div>
                        <div className="font-bold mt-2">
                          <span
                            contentEditable
                            suppressContentEditableWarning
                            onBlur={handleFieldBlur('author')}
                            className="editable-field"
                          >
                            {activeItem.author}
                          </span>
                        </div>
                        <div
                          contentEditable
                          suppressContentEditableWarning
                          onBlur={handleFieldBlur('role')}
                          className="editable-field"
                        >
                          {activeItem.role}
                        </div>
                        <div>
                          Matrícula n.º{' '}
                          <span
                            contentEditable
                            suppressContentEditableWarning
                            onBlur={handleFieldBlur('reg')}
                            className="editable-field"
                          >
                            {activeItem.reg}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* LOG DE PROCESSAMENTO EM TEMPO REAL */}
          <div className="bg-slate-900 text-slate-100 border-t border-slate-700 shrink-0">
            <div className="px-3 py-1.5 flex items-center justify-between text-[11px]">
              <button
                onClick={() => setShowLogs((v) => !v)}
                className="font-semibold text-sky-300 hover:text-white flex items-center gap-1.5"
              >
                <span>Log de Processamento ({logs.length})</span>
                <span>{showLogs ? '▼' : '▲'}</span>
              </button>
              <div className="flex items-center gap-2">
                {logs.length > 0 && (
                  <>
                    <button
                      onClick={() => {
                        void navigator.clipboard?.writeText(logs.join('\n'))
                        notify('Log copiado para a área de transferência!')
                      }}
                      className="text-[10px] px-2 py-0.5 rounded bg-slate-700 hover:bg-slate-600 text-white"
                    >
                      Copiar Log
                    </button>
                    <button
                      onClick={() => setLogs([])}
                      className="text-[10px] text-slate-400 hover:text-white"
                    >
                      Limpar
                    </button>
                  </>
                )}
              </div>
            </div>
            {showLogs && (
              <div className="max-h-36 overflow-y-auto px-3 pb-2 font-mono text-[10px] space-y-0.5 text-slate-300 border-t border-slate-800 pt-1.5">
                {logs.length === 0 ? (
                  <div className="text-slate-500 italic">Nenhum evento registrado ainda.</div>
                ) : (
                  logs.map((line, i) => (
                    <div key={i} className={line.includes('Aviso:') || line.includes('Erro') ? 'text-amber-300' : ''}>
                      {line}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* MODAL: PORTAL SETTINGS */}
      {showPortalModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-5 shadow-2xl space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <h3 className="text-sm font-bold text-[#0F3D5E]">Configuração ArcGIS Enterprise — DF Legal</h3>
              <button onClick={() => setShowPortalModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>
            <div className="space-y-2">
              <div>
                <label className="block font-semibold text-slate-700 mb-0.5">Portal URL</label>
                <input
                  value={settings.portalUrl}
                  onChange={(e) => setSettings({ ...settings, portalUrl: e.target.value })}
                  className="w-full border border-slate-300 rounded px-2.5 py-1.5"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-700 mb-0.5">WebMap Item ID</label>
                  <input
                    value={settings.webMapId}
                    onChange={(e) => setSettings({ ...settings, webMapId: e.target.value })}
                    className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-0.5">OAuth Client ID</label>
                  <input
                    value={settings.oauthClientId}
                    onChange={(e) => setSettings({ ...settings, oauthClientId: e.target.value })}
                    className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-0.5">Print Service URL</label>
                <input
                  value={settings.printServiceUrl}
                  onChange={(e) => setSettings({ ...settings, printServiceUrl: e.target.value })}
                  className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono text-[11px]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                onClick={() => setShowPortalModal(false)}
                className="px-3 py-1.5 rounded bg-slate-100 font-medium text-slate-700"
              >
                Cancelar
              </button>
              <button
                onClick={handleSavePortalSettings}
                className="px-3.5 py-1.5 rounded bg-[#0079C1] font-semibold text-white"
              >
                Salvar e Reconectar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: METODOLOGIA TÉCNICA E REFERÊNCIAS */}
      {showMethodModal && (
        <div
          onClick={() => setShowMethodModal(false)}
          className="fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 max-w-3xl w-full max-h-[88vh] flex flex-col shadow-2xl overflow-hidden text-xs"
          >
            <div className="bg-[#0F3D5E] text-white px-5 py-3 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 font-bold text-sm">
                <BookOpen className="w-4 h-4 text-sky-300" />
                <span>Metodologia Técnica — Análise de Interferências & Detecção de Edificações</span>
              </div>
              <button onClick={() => setShowMethodModal(false)} className="hover:text-amber-300">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-slate-700 leading-relaxed">
              <section className="space-y-1.5">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#0F3D5E] border-b border-slate-200 pb-1">
                  1. Análise Espacial de Interferências no Portal Monitora/DF (ArcGIS Enterprise)
                </h4>
                <p>
                  A aplicação conecta-se via <strong>OAuth 2.0 (Authorization Code)</strong> ao portal institucional <strong>Monitora/DF</strong>
                  (<code>monitora.dflegal.df.gov.br/portal</code>) utilizando o <strong>ArcGIS Maps SDK for JavaScript 4.33</strong> (<code>@arcgis/core</code>) e consulta todas as camadas operacionais do WebMap de referência.
                </p>
                <ul className="list-disc pl-5 space-y-1">
                  <li><strong>Pareamento automático Ponto + Polígono (KML, KMZ, GeoJSON e Shapefile .zip):</strong> quando um arquivo traz pontos de referência e polígonos (croquis) sobrepostos, o motor funde cada par em <strong>1 único UGM</strong> sem duplicação — executando a interferência espacial sobre o <strong>polígono</strong> e preservando a <strong>coordenada exata do ponto</strong> como referência no mapa e no cabeçalho. Pontos isolados (sem polígono) executam interferência sobre o próprio ponto.</li>
                  <li><strong>Ordenação oficial e leitura de atributos:</strong> as camadas intersectadas (<code>spatialRelationship = &apos;intersects&apos;</code>) são ordenadas em <strong>1º Situação Fundiária → 2º Situação Urbanística → 3º Situação Ambiental → 4º Outras</strong>. No <strong>PDOT/2026</strong>, extrai-se automaticamente <em>Macrozona + Classe de Zoneamento Urbano/Rural + Sigla</em>; em <strong>Ações Judiciais</strong>, exibem-se <em>Processo CNJ/PJe</em> e <em>SEI</em> com pop-up legível exclusivo; nas demais camadas, gera-se legenda limpa (cor real da feição + nome da classe).</li>
                  <li><strong>Mapa de Localização Geral e Exportação:</strong> o Mapa 1 incorpora o encarte de localização geral (RA/DF) e o relatório é gerado nativamente em <strong>Word (.docx OOXML)</strong>, <strong>PDF (jsPDF)</strong>, <strong>PNG multi-página</strong> e <strong>Lote Completo (.zip)</strong>.</li>
                </ul>
              </section>

              <section className="space-y-1.5">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#0F3D5E] border-b border-slate-200 pb-1">
                  2. Segmentação de Edificações, Pareamento Multi-Áreas &amp; MobileSAM ONNX (Client-Side)
                </h4>
                <p>
                  Toda a análise histórica sobre prints do <strong>Google Earth Pro</strong> roda 100% no navegador (GitHub Pages estático, sem servidor externo), combinando dois motores complementares:
                </p>
                <ol className="list-decimal pl-5 space-y-1">
                  <li><strong>Isolamento de Múltiplos Polígonos e Alinhamento Procrustes (Invariante à Rotação):</strong> a máscara RGB (<em>Borda Ciano, Amarela ou Vermelha</em>) separa cada polígono desenhado no Google Earth Pro e faz o pareamento geográfico 1-para-1 com os UGMs da fila (testando rotações de câmera de <code>-60°</code> a <code>+60°</code>), recortando automaticamente a imagem exclusiva de cada UGM na ordem exata da fila (<code>Área 1..N</code>).</li>
                  <li><strong>Detector Espectral-Morfológico por Contorno Poligonal:</strong> aplica normalização radiométrica (2%–98%), supressão de vegetação/solo exposto (<em>ExG</em> + HSV), fechamento morfológico de 2 passos (para manter telhados de duas águas e galpões unidos), filtro de borda (<em>Sobel</em>), retangularidade orientada (OBB) e extração do contorno real (<em>Moore-Neighbor + Douglas-Peucker</em>), com controles manuais de <em>Confiança, px², Forma, Borda e Cores de Telhado</em>.</li>
                  <li><strong>Segmentação Interativa com MobileSAM ONNX (<code>onnxruntime-web</code> WASM):</strong> dentro do editor de imagens, o modelo <strong>MobileSAM</strong> (encoder leve <code>1024×1024</code> + decoder oficial da Meta em ONNX, rodando em <code>WASM numThreads=1 + SIMD</code> com cache local) codifica a imagem uma única vez (~2 s em CPU) e segmenta qualquer telhado, galpão, desmatamento ou área de entulho em <strong>~15 ms por clique</strong>.</li>
                  <li><strong>Enquadramento Interativo Multi-Anos (Pan &amp; Zoom até 16×):</strong> o modo <em>Enquadrar / Mover Área</em> preserva o print inteiro original (<code>fullDataUrl</code>) e permite mover e aproximar livremente até o polígono exato do UGM, sincronizando a mesma janela (<code>cropViewport</code>) em todos os anos simultaneamente e executando a detecção individualmente em cada ano.</li>
                  <li><strong>Edição Vetorial, Ocorrências e Propagação Temporal:</strong> o editor permite apagar segmentos automáticos errados (<em>Borracha</em>), vetorizar edificações (<code>+1</code> na contagem) ou registrar ocorrências e rótulos (<em>Desmatamento, Limpeza, Cercamento, Despejo de Entulho, Esgoto, Aterro, Observação</em>) sem alterar a contagem de edificações. Desenhos aplicados em um ano propagam automaticamente para os anos posteriores até serem apagados.</li>
                  <li><strong>Persistência de Sessões (IndexedDB Deduplicado + Backup <code>.ugm.zip</code>):</strong> sessões completas podem ser salvas localmente no navegador com deduplicação automática de imagens (reduzindo ~85% do espaço), exclusão sob demanda para liberar disco e exportação/importação portátil em pacote único <code>.ugm.zip</code> (sem descompactar) para continuidade em outro computador.</li>
                </ol>
                <p className="bg-amber-50 border border-amber-200 rounded p-2 text-[11px] text-amber-900">
                  <strong>Limitação Cartográfica:</strong> as detecções automáticas, segmentações assistidas e prints do Google Earth Pro constituem aproximações indicativas sem precisão cartográfica (não atendem ao PEC-A), devendo ser confirmadas em vistoria de campo.
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#0F3D5E] border-b border-slate-200 pb-1">
                  3. Referências Bibliográficas e Normativas
                </h4>
                <ul className="list-disc pl-5 space-y-1 text-[11px]">
                  <li><strong>Zhang, C., Han, D., Qiao, Y., Kim, J. U., Bae, S.-H., Lee, S., &amp; Hong, C. S. (2023).</strong> <em>Faster Segment Anything: Towards Lightweight SAM for Mobile Applications (MobileSAM).</em> arXiv:2306.14289.</li>
                  <li><strong>Kirillov, A., et al. (2023).</strong> <em>Segment Anything (SAM).</em> Meta AI Research / ICCV 2023.</li>
                  <li><strong>Woebbecke, D. M., Meyer, G. E., Von Bargen, K., &amp; Mortensen, D. A. (1995).</strong> <em>Color indices for weed identification under various soil, residue, and lighting conditions.</em> Transactions of the ASAE, 38(1), 259–269. (Índice ExG).</li>
                  <li><strong>Sobel, I., &amp; Feldman, G. (1968).</strong> <em>A 3×3 Isotropic Gradient Operator for Image Processing.</em> Stanford AI Lab.</li>
                  <li><strong>Gonzalez, R. C., &amp; Woods, R. E. (2018).</strong> <em>Digital Image Processing</em> (4th ed.). Pearson. (Morfologia matemática, Moore-Neighbor e componentes conectados).</li>
                  <li><strong>Douglas, D. H., &amp; Peucker, T. K. (1973).</strong> <em>Algorithms for the reduction of the number of points required to represent a digitized line.</em> Cartographica, 10(2), 112–122.</li>
                  <li><strong>Esri (2025) &amp; Distrito Federal (2026).</strong> <em>ArcGIS Maps SDK for JavaScript 4.33</em>, <em>PDOT (LC nº 1.065/2026)</em>, <em>Monitora/DF (DF Legal)</em>, <em>Geoportal (SEDUH)</em>, <em>SISDIA (SEMA/IBRAM)</em> e <em>Terrageo (Terracap)</em>.</li>
                </ul>
              </section>
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end shrink-0">
              <button
                onClick={() => setShowMethodModal(false)}
                className="px-4 py-1.5 rounded bg-[#0F3D5E] text-white font-semibold"
              >
                Fechar Metodologia
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: TUTORIAL PASSO A PASSO COMPLETO */}
      {showHelpModal && (
        <div
          onClick={() => setShowHelpModal(false)}
          className="fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 max-w-3xl w-full max-h-[88vh] flex flex-col shadow-2xl overflow-hidden text-xs"
          >
            <div className="bg-[#0079C1] text-white px-5 py-3 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 font-bold text-sm">
                <HelpCircle className="w-4 h-4" />
                <span>Tutorial Passo a Passo — Da Análise de Interferência ao Relatório UGM Automatizado</span>
              </div>
              <button onClick={() => setShowHelpModal(false)} className="hover:text-amber-300">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-slate-700 leading-relaxed">
              <ol className="list-decimal pl-5 space-y-2.5">
                <li>
                  <strong>Acesso ao Portal Monitora/DF:</strong> ao abrir o aplicativo, autentique-se com sua conta institucional (<code>monitora.dflegal.df.gov.br</code>). O selo verde no topo direito confirma quantas camadas operacionais foram conectadas.
                </li>
                <li>
                  <strong>Aba 1 — Entrada &amp; Lote:</strong> suba seu arquivo <strong>KML, KMZ, GeoJSON ou Shapefile (.zip)</strong> (ou desenhe no mapa / cole coordenadas). Se o arquivo contiver <strong>Pontos + Polígonos sobrepostos</strong>, o sistema une cada par automaticamente em <strong>1 único UGM</strong> (sem duplicar), usando o polígono para interferência e o ponto como coordenada exata de referência. Preencha <strong>N.º UGM Inicial, Ano, Data, SEI e Responsável</strong> e clique em <strong>Rodar Análise em Lote</strong>.
                </li>
                <li>
                  <strong>Aba 2 — Triagem de Interferências &amp; Captura:</strong> deixe a chave em <strong>Aplicar ao Lote (Todas)</strong> para ver o consolidado de todas as camadas encontradas nos UGMs, desmarque o que não entra no relatório e clique em <strong>Capturar Lote</strong> (ou <em>Capturar Item</em>). Cada mapa já é salvo com a legenda limpa (e pop-up completo exclusivo em Ações Judiciais).
                </li>
                <li>
                  <strong>Aba 3 — Série Histórica, Recorte Multi-Áreas &amp; MobileSAM (1 Clique):</strong>
                  <ul className="list-disc pl-5 mt-1 space-y-1">
                    <li>Exporte os prints anuais no <strong>Google Earth Pro</strong> via <em>Arquivo → Salvar → Salvar imagem</em> (sem o painel lateral) com os polígonos desenhados em espessura visível (ex.: ciano, amarelo ou vermelho) e suba todos os anos na Aba 3.</li>
                    <li>Em <strong>Máscara no Print RGB</strong>, selecione a cor da borda usada (ex.: <strong>Borda Ciano</strong>) e clique em <strong>Detectar Edificações</strong>.</li>
                    <li><strong>Enquadrar / Mover Área (Recomendado para múltiplos polígonos):</strong> use o seletor <strong>← [Área 1 • UGM ...] →</strong> no topo da Aba 3 para escolher o UGM, clique na miniatura do 1º ano (mais antigo) e clique em <strong>Enquadrar / Mover Área</strong>. Arraste e dê zoom (até <strong>16×</strong>) até enquadrar o polígono exato daquele UGM, escolha a borda (<em>Ciano, Amarela, Vermelha ou Imagem Inteira</em>) e clique em <strong>Sincronizar Todos os Anos &amp; Detectar Aqui</strong> — todos os anos ficam alinhados no mesmo zoom e posição com detecção individual automática.</li>
                    <li><strong>Revisão fina no Editor + MobileSAM (1 Clique):</strong> selecione um UGM, clique na miniatura do ano mais antigo (ex.: <code>2018</code>) e use:
                      <ul className="list-disc pl-5 mt-0.5 space-y-0.5">
                        <li><strong>Apagar Segmento/Traço:</strong> clique sobre qualquer segmento automático falso para removê-lo.</li>
                        <li><strong>MobileSAM (1 Clique):</strong> selecione o tipo do desenho (<strong>Edificação (+1)</strong> ou ocorrências como <em>Desmatamento, Limpeza, Cercamento, Entulho, Esgoto, Aterro, Observação</em>) e clique <strong>1 vez</strong> no centro do telhado ou área para o MobileSAM recortar o polígono exato (~15 ms/clique após o carregamento inicial em cache).</li>
                        <li><strong>Texto / Rótulo e Observação na imagem:</strong> insira etiquetas legíveis ou uma faixa de observação no rodapé da figura.</li>
                      </ul>
                    </li>
                    <li><strong>Propagação entre anos:</strong> ao clicar em <strong>Aplicar no Relatório</strong> no primeiro ano, os desenhos e rótulos aparecem automaticamente nos anos seguintes. Se uma edificação for removida em um ano posterior, abra aquele ano, apague o polígono com a borracha e clique em <strong>Aplicar no Relatório</strong>.</li>
                  </ul>
                </li>
                <li>
                  <strong>Aba 4 — Revisão de Textos e Exportação:</strong> revise cabeçalho, introdução, observações e assinatura (todos editáveis com clique) e baixe em <strong>Word (.docx)</strong>, <strong>PDF</strong>, <strong>PNGs (Todas)</strong> ou <strong>Lote Completo ZIP</strong>.
                </li>
                <li>
                  <strong>Salvar Sessão &amp; Continuar Depois (ou em Outro PC):</strong> clique no botão verde <strong>Sessões</strong> no topo para salvar todo o progresso no navegador (por data/UGM/grupo) e excluir sessões antigas quando terminar para liberar espaço. Para continuar em outro computador, clique em <strong>Exportar Backup (.ugm.zip)</strong> e, no outro PC, use <strong>Importar Backup (.ugm.zip)</strong> selecionando o <strong>arquivo <code>.ugm.zip</code> inteiro (NÃO descompacte)</strong>.
                </li>
              </ol>

              <div className="bg-sky-50 border border-sky-200 rounded-lg p-3 space-y-1 text-[11px]">
                <div className="font-bold text-[#0F3D5E]">Resumo Técnico (Referência Rápida):</div>
                <p>
                  Integração nativa <strong>Monitora/DF (ArcGIS 4.33)</strong> + pareamento <strong>Ponto/Polígono</strong> + alinhamento <strong>Procrustes</strong> + segmentação espectral-morfológica (<em>ExG + Sobel + Moore-Neighbor/Douglas-Peucker</em>) + <strong>MobileSAM ONNX</strong> (<code>onnxruntime-web</code> WASM em cache local). Detalhes e referências completas no botão <strong>Metodologia</strong>.
                </p>
              </div>
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
              <button
                onClick={() => {
                  setShowHelpModal(false)
                  setShowMethodModal(true)
                }}
                className="text-xs font-semibold text-[#0079C1] hover:underline"
              >
                Abrir Metodologia &amp; Referências →
              </button>
              <button
                onClick={() => setShowHelpModal(false)}
                className="px-4 py-1.5 rounded bg-[#0F3D5E] text-white font-semibold"
              >
                Entendi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* JANELA AUXILIAR DE INSPEÇÃO E DESENHO MANUAL EM TELA */}
      {inspectorIdx !== null && activeItem && activeItem.histImages[inspectorIdx] && (() => {
        const curImg = activeItem.histImages[inspectorIdx]
        const curRow = activeItem.occupancy.find((r) => String(r.year) === String(curImg.year))
        return (
          <ImageAnnotationEditor
            imageUrl={curImg.annotatedDataUrl || curImg.dataUrl}
            fullImageUrl={curImg.fullDataUrl || curImg.dataUrl}
            initialViewport={curImg.cropViewport}
            defaultBorderColor={borderMaskColor}
            onSyncViewportAndDetect={handleSyncViewportAndDetect}
            onAccumulateViewportDetect={handleAccumulateViewportDetect}
            cleanBgUrl={curImg.cleanBgDataUrl}
            initialAutoBoxes={curImg.autoBoxes}
            initialShapes={curImg.manualShapes}
            initialFooterNote={curImg.footerNote}
            yearLabel={curImg.year}
            title={`Inspeção, Borracha de Segmentos e Desenho — Ano ${curImg.year}`}
            statsBadge={
              curRow
                ? `Total: ${curRow.total} | +${curRow.added} Novas | -${curRow.removed} Removidas`
                : undefined
            }
            hasPrev={inspectorIdx > 0}
            hasNext={inspectorIdx < activeItem.histImages.length - 1}
            onPrev={() => setInspectorIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
            onNext={() =>
              setInspectorIdx((i) =>
                i !== null && i < activeItem.histImages.length - 1 ? i + 1 : i
              )
            }
            onApply={async (
              mergedUrl,
              finalTotalCount,
              remainingAutoBoxes,
              savedShapes,
              savedFooterNote,
              deletedShapeIds
            ) => {
              const targetIdx = inspectorIdx
              const targetYear = curImg.year
              const targetYearNum = parseInt(targetYear, 10)
              const snapshotHist = activeItem.histImages

              // Build updated histImages: save current year + propagate manual shapes to subsequent years!
              const nextHist = await Promise.all(
                snapshotHist.map(async (h, i) => {
                  if (i === targetIdx) {
                    const prevDeleted = h.deletedShapeIds || []
                    const mergedDeleted = Array.from(new Set([...prevDeleted, ...deletedShapeIds]))
                    return {
                      ...h,
                      annotatedDataUrl: mergedUrl,
                      autoBoxes: remainingAutoBoxes,
                      manualShapes: savedShapes,
                      deletedShapeIds: mergedDeleted,
                      footerNote: savedFooterNote,
                      detectedCount: finalTotalCount,
                    }
                  }

                  const hYearNum = parseInt(h.year, 10)
                  const isSubsequent =
                    !Number.isNaN(targetYearNum) && !Number.isNaN(hYearNum)
                      ? hYearNum > targetYearNum
                      : i > targetIdx

                  if (!isSubsequent) return h

                  const existingDeleted = new Set([...(h.deletedShapeIds || []), ...deletedShapeIds])
                  const existingShapes = (h.manualShapes || []).filter((s) => !existingDeleted.has(s.id))
                  const existingMap = new Map(existingShapes.map((s) => [s.id, s]))

                  for (const s of savedShapes) {
                    if (!existingDeleted.has(s.id)) {
                      existingMap.set(s.id, s)
                    }
                  }

                  const mergedShapes = Array.from(existingMap.values())
                  const nextAuto = h.autoBoxes || []
                  const nextManualBuildings = mergedShapes.filter((s) => s.countsAsBuilding).length
                  const nextTotal = nextAuto.length + nextManualBuildings

                  const bgForRender = h.cleanBgDataUrl || h.dataUrl
                  const nextAnnotatedUrl = await renderCompositeAnnotatedImage(
                    bgForRender,
                    h.year,
                    nextAuto,
                    mergedShapes,
                    h.footerNote || '',
                    Boolean(h.cleanBgDataUrl)
                  )

                  return {
                    ...h,
                    annotatedDataUrl: nextAnnotatedUrl,
                    manualShapes: mergedShapes,
                    deletedShapeIds: Array.from(existingDeleted),
                    detectedCount: nextTotal,
                  }
                })
              )

              const totalsByYear = new Map(
                nextHist.map((h) => [String(h.year), h.detectedCount ?? 0])
              )

              updateActiveItem((it) => ({
                ...it,
                histImages: nextHist,
                occupancy: it.occupancy.map((row) =>
                  totalsByYear.has(String(row.year))
                    ? { ...row, total: totalsByYear.get(String(row.year))! }
                    : row
                ),
              }))
              notify(
                `Desenhos e contagem de ${targetYear} (Total: ${finalTotalCount}) aplicados e propagados para os anos seguintes!`
              )
              setInspectorIdx(null)
            }}
            onClose={() => setInspectorIdx(null)}
          />
        )
      })()}

      {/* MODAL: GERENCIADOR DE SESSÕES (SALVAR, RETOMAR, BACKUP E EXCLUIR) */}
      {showSessionModal && (
        <div
          onClick={() => setShowSessionModal(false)}
          className="fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full max-h-[88vh] flex flex-col shadow-2xl overflow-hidden text-xs"
          >
            <div className="bg-[#0F3D5E] text-white px-5 py-3 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 font-bold text-sm">
                <FolderOpen className="w-4 h-4 text-emerald-300" />
                <span>Sessões de Trabalho — Salvar, Retomar &amp; Liberar Espaço</span>
              </div>
              <button onClick={() => setShowSessionModal(false)} className="hover:text-amber-300">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-4">
              {/* Save current session */}
              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3 space-y-2">
                <div className="font-bold text-emerald-950 text-xs">
                  Salvar Sessão Atual ({queue.length} UGM{queue.length === 1 ? '' : 's'} na fila)
                </div>
                <p className="text-[11px] text-emerald-900/80">
                  Salva tudo no navegador (IndexedDB): fila de UGMs, interferências, mapas capturados, prints históricos, enquadramentos, desenhos manuais, rótulos e textos editados.
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={sessionNameInput}
                    onChange={(e) => setSessionNameInput(e.target.value)}
                    placeholder="Nome da sessão (ex.: 07/12/2026 — Varjão UGMs 629 a 638)..."
                    className="flex-1 min-w-[220px] border border-emerald-300 rounded px-2.5 py-1.5 bg-white text-xs text-slate-800"
                  />
                  <button
                    disabled={sessionBusy || queue.length === 0}
                    onClick={() => void handleSaveCurrentSession()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {sessionBusy ? 'Salvando...' : 'Salvar no Navegador'}
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-emerald-200/70">
                  <button
                    disabled={queue.length === 0}
                    onClick={handleExportSessionFile}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-emerald-300 text-emerald-900 hover:bg-emerald-100 text-[11px] font-semibold disabled:opacity-50"
                  >
                    Exportar Backup (.ugm.json)
                  </button>
                  <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-[11px] font-semibold cursor-pointer">
                    <span>Importar Backup (.ugm.json)</span>
                    <input
                      type="file"
                      accept=".json,.ugm.json"
                      className="hidden"
                      onChange={(e) => {
                        void handleImportSessionFile(e.target.files)
                        e.target.value = ''
                      }}
                    />
                  </label>
                  <span className="text-[10px] text-slate-500">
                    Selecione o arquivo .ugm.zip inteiro (NÃO descompacte) para continuar em outro computador com todas as imagens.
                  </span>
                </div>
              </div>

              {/* Saved sessions list */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#0F3D5E] text-xs">
                    Sessões Salvas Neste Navegador ({savedSessions.length})
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-500">
                      Espaço usado:{' '}
                      <strong>
                        {formatBytesPtBr(savedSessions.reduce((acc, s) => acc + (s.sizeBytes || 0), 0))}
                      </strong>
                    </span>
                    {savedSessions.length > 0 && (
                      <button
                        disabled={sessionBusy}
                        onClick={async () => {
                          setSessionBusy(true)
                          try {
                            await clearAllSessionsFromDb()
                            await refreshSessionsList()
                            notify('Todas as sessões locais foram excluídas!')
                          } finally {
                            setSessionBusy(false)
                          }
                        }}
                        className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100 text-[10px] font-semibold"
                      >
                        Limpar Tudo
                      </button>
                    )}
                  </div>
                </div>

                {savedSessions.length === 0 ? (
                  <p className="text-center text-slate-500 italic py-6 border border-dashed border-slate-200 rounded-lg">
                    Nenhuma sessão salva ainda. Clique em &ldquo;Salvar no Navegador&rdquo; acima para guardar seu progresso.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {savedSessions.map((sess) => (
                      <div
                        key={sess.id}
                        className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-white transition"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-slate-800 truncate">{sess.name}</div>
                          <div className="text-[10px] text-slate-500">
                            {new Date(sess.savedAt).toLocaleString('pt-BR')} • {sess.ugmRange} ({sess.ugmCount} área{sess.ugmCount === 1 ? '' : 's'}) •{' '}
                            <strong>{formatBytesPtBr(sess.sizeBytes)}</strong>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            disabled={sessionBusy}
                            onClick={() => void handleLoadSavedSession(sess.id)}
                            className="px-2.5 py-1 rounded bg-[#0079C1] hover:bg-[#0066a3] text-white font-semibold text-[11px]"
                          >
                            Retomar
                          </button>
                          <button
                            disabled={sessionBusy}
                            onClick={() => void handleDeleteSavedSession(sess.id, sess.name)}
                            className="px-2 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100 font-semibold text-[11px]"
                            title="Excluir sessão e liberar espaço"
                          >
                            Excluir
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="px-5 py-2.5 bg-slate-50 border-t border-slate-200 flex justify-end shrink-0">
              <button
                onClick={() => setShowSessionModal(false)}
                className="px-4 py-1.5 rounded bg-[#0F3D5E] text-white font-semibold"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* EDITOR DE DESENHO E ANOTAÇÕES PARA MAPA 1 E MAPAS DE INTERFERÊNCIA */}
      {mapEditorTarget && activeItem && (() => {
        const isSit = mapEditorTarget.kind === 'situation'
        const targetInf = !isSit
          ? activeItem.interferences.find((x) => x.id === mapEditorTarget.infId)
          : null
        const imgUrl = isSit ? activeItem.situationMapDataUrl : targetInf?.mapImageDataUrl || ''
        if (!imgUrl) return null
        return (
          <ImageAnnotationEditor
            imageUrl={imgUrl}
            yearLabel={activeItem.ugmYear}
            title={
              isSit
                ? `Editar / Anotar — Mapa 1: Situação (UGM ${activeItem.ugmNumber}/${activeItem.ugmYear})`
                : `Editar / Anotar — ${targetInf?.layerName || 'Mapa de Interferência'}`
            }
            hasPrev={false}
            hasNext={false}
            onPrev={() => {}}
            onNext={() => {}}
            onApply={(mergedUrl) => {
              if (isSit) {
                updateActiveItem((it) => ({ ...it, situationMapDataUrl: mergedUrl }))
                notify('Anotações aplicadas ao Mapa 1: Situação!')
              } else if (targetInf) {
                updateActiveItem((it) => ({
                  ...it,
                  interferences: it.interferences.map((x) =>
                    x.id === targetInf.id ? { ...x, mapImageDataUrl: mergedUrl } : x
                  ),
                }))
                notify(`Anotações aplicadas ao mapa "${targetInf.layerName}"!`)
              }
              setMapEditorTarget(null)
            }}
            onClose={() => setMapEditorTarget(null)}
          />
        )
      })()}

      {/* TOAST */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 bg-[#0F3D5E] text-white text-xs font-medium px-4 py-2.5 rounded-lg shadow-xl border border-sky-400/30">
          {toast}
        </div>
      )}
    </div>
  )
}
