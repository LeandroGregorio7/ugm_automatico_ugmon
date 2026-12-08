import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Circle,
  Eraser,
  MapPin,
  Minus,
  Pencil,
  Pentagon,
  Redo2,
  Loader2,
  Sparkles,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react'
import type { ManualAnnotationShape } from '@/types/ugm'
import { segmentClickWithMobileSam } from '@/lib/mobilesam-onnx'

export type DrawTool =
  | 'point'
  | 'line'
  | 'rect'
  | 'circle'
  | 'polygon'
  | 'freehand'
  | 'text'
  | 'mobilesam'
  | 'eraser'

export type AnnotationCategoryKey =
  | 'edificacao'
  | 'desmatamento'
  | 'limpeza'
  | 'cercamento'
  | 'entulho'
  | 'esgoto'
  | 'aterro'
  | 'observacao'

interface CategoryPreset {
  key: AnnotationCategoryKey
  label: string
  shortLabel: string
  color: string
  countsAsBuilding: boolean
  defaultShowLabel: boolean
}

const CATEGORY_PRESETS: CategoryPreset[] = [
  {
    key: 'edificacao',
    label: 'Edificação',
    shortLabel: 'Edificação (+1)',
    color: '#EF4444',
    countsAsBuilding: true,
    defaultShowLabel: false,
  },
  {
    key: 'desmatamento',
    label: 'Desmatamento',
    shortLabel: 'Desmatamento',
    color: '#F97316',
    countsAsBuilding: false,
    defaultShowLabel: true,
  },
  {
    key: 'limpeza',
    label: 'Limpeza de Área',
    shortLabel: 'Limpeza',
    color: '#FACC15',
    countsAsBuilding: false,
    defaultShowLabel: true,
  },
  {
    key: 'cercamento',
    label: 'Cercamento',
    shortLabel: 'Cercamento',
    color: '#A855F7',
    countsAsBuilding: false,
    defaultShowLabel: true,
  },
  {
    key: 'entulho',
    label: 'Despejo de Entulho',
    shortLabel: 'Entulho',
    color: '#EC4899',
    countsAsBuilding: false,
    defaultShowLabel: true,
  },
  {
    key: 'esgoto',
    label: 'Esgoto',
    shortLabel: 'Esgoto',
    color: '#22D3EE',
    countsAsBuilding: false,
    defaultShowLabel: true,
  },
  {
    key: 'aterro',
    label: 'Aterro / Terraplanagem',
    shortLabel: 'Aterro',
    color: '#84CC16',
    countsAsBuilding: false,
    defaultShowLabel: true,
  },
  {
    key: 'observacao',
    label: 'Observação',
    shortLabel: 'Observação',
    color: '#FFFFFF',
    countsAsBuilding: false,
    defaultShowLabel: true,
  },
]

export interface AutoBoxItem {
  x: number
  y: number
  w: number
  h: number
  confidence: number
  polygon?: Array<{ x: number; y: number }>
}

interface EditorSnapshot {
  shapes: ManualAnnotationShape[]
  autoBoxes: AutoBoxItem[]
}

function drawLabelPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  accentColor: string,
  fontPx: number
) {
  if (!text) return
  ctx.save()
  ctx.font = `bold ${fontPx}px Arial, sans-serif`
  const padX = 7
  const padY = 4
  const tw = Math.ceil(ctx.measureText(text).width)
  const boxW = tw + padX * 2
  const boxH = fontPx + padY * 2
  const bx = Math.max(4, Math.min(ctx.canvas.width - boxW - 4, x))
  const by = Math.max(32, Math.min(ctx.canvas.height - boxH - 4, y - boxH))

  ctx.fillStyle = 'rgba(15, 23, 42, 0.86)'
  ctx.fillRect(bx, by, boxW, boxH)
  ctx.strokeStyle = accentColor
  ctx.lineWidth = 1.6
  ctx.strokeRect(bx, by, boxW, boxH)

  ctx.fillStyle = accentColor === '#FFFFFF' ? '#FFFFFF' : '#F8FAFC'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.fillText(text, bx + padX, by + padY)
  ctx.restore()
}

function getShapeAnchor(sh: ManualAnnotationShape): { x: number; y: number } {
  if (sh.points.length === 0) return { x: 10, y: 40 }
  if (sh.tool === 'text' || sh.tool === 'point') return sh.points[0]
  let minY = sh.points[0].y
  let bestX = sh.points[0].x
  for (const p of sh.points) {
    if (p.y < minY) {
      minY = p.y
      bestX = p.x
    }
  }
  return { x: bestX, y: minY - 4 }
}

function drawShapeOnCtx(ctx: CanvasRenderingContext2D, sh: ManualAnnotationShape) {
  if (sh.points.length === 0) return
  ctx.save()
  ctx.strokeStyle = sh.color
  ctx.fillStyle = sh.color
  ctx.lineWidth = sh.lineWidth
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  const fontPx = sh.lineWidth <= 2 ? 12 : sh.lineWidth <= 3 ? 14 : 18

  if (sh.tool === 'text') {
    const p = sh.points[0]
    drawLabelPill(ctx, sh.labelText || 'Observação', p.x, p.y, sh.color, fontPx)
    ctx.restore()
    return
  }

  if (sh.tool === 'point') {
    const p = sh.points[0]
    ctx.beginPath()
    ctx.arc(p.x, p.y, Math.max(5, sh.lineWidth * 2), 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#FFFFFF'
    ctx.lineWidth = 2
    ctx.stroke()
  } else if (sh.tool === 'line' && sh.points.length >= 2) {
    const [p1, p2] = [sh.points[0], sh.points[sh.points.length - 1]]
    ctx.beginPath()
    ctx.moveTo(p1.x, p1.y)
    ctx.lineTo(p2.x, p2.y)
    ctx.stroke()
  } else if (sh.tool === 'rect' && sh.points.length >= 2) {
    const [p1, p2] = [sh.points[0], sh.points[sh.points.length - 1]]
    const x = Math.min(p1.x, p2.x)
    const y = Math.min(p1.y, p2.y)
    const w = Math.abs(p2.x - p1.x)
    const h = Math.abs(p2.y - p1.y)
    ctx.fillStyle = `${sh.color}28`
    ctx.fillRect(x, y, w, h)
    ctx.strokeRect(x, y, w, h)
  } else if (sh.tool === 'circle' && sh.points.length >= 2) {
    const [p1, p2] = [sh.points[0], sh.points[sh.points.length - 1]]
    const r = Math.hypot(p2.x - p1.x, p2.y - p1.y)
    ctx.beginPath()
    ctx.arc(p1.x, p1.y, r, 0, Math.PI * 2)
    ctx.fillStyle = `${sh.color}28`
    ctx.fill()
    ctx.stroke()
  } else if (sh.tool === 'freehand' && sh.points.length >= 2) {
    ctx.beginPath()
    ctx.moveTo(sh.points[0].x, sh.points[0].y)
    for (let i = 1; i < sh.points.length; i++) ctx.lineTo(sh.points[i].x, sh.points[i].y)
    ctx.stroke()
  } else if (sh.tool === 'polygon' && sh.points.length >= 2) {
    ctx.beginPath()
    ctx.moveTo(sh.points[0].x, sh.points[0].y)
    for (let i = 1; i < sh.points.length; i++) ctx.lineTo(sh.points[i].x, sh.points[i].y)
    ctx.closePath()
    ctx.fillStyle = `${sh.color}28`
    ctx.fill()
    ctx.stroke()
  }

  if (sh.labelText) {
    const anchor = getShapeAnchor(sh)
    drawLabelPill(ctx, sh.labelText, anchor.x, anchor.y, sh.color, Math.max(11, fontPx - 2))
  }
  ctx.restore()
}

function drawSceneOnCtx(
  ctx: CanvasRenderingContext2D,
  bg: HTMLImageElement,
  autoBoxes: AutoBoxItem[],
  shapes: ManualAnnotationShape[],
  footerNote: string,
  yearLabel: string,
  usingCleanBg: boolean,
  includeTopBanner: boolean,
  draftShape?: ManualAnnotationShape | null,
  polyPoints?: Array<{ x: number; y: number }>,
  activeColor = '#EF4444',
  activeLineWidth = 3
) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  ctx.drawImage(bg, 0, 0, ctx.canvas.width, ctx.canvas.height)

  if (usingCleanBg) {
    ctx.save()
    ctx.font = 'bold 10px Arial, sans-serif'
    for (const b of autoBoxes) {
      const poly =
        b.polygon && b.polygon.length >= 3
          ? b.polygon
          : [
              { x: b.x, y: b.y },
              { x: b.x + b.w, y: b.y },
              { x: b.x + b.w, y: b.y + b.h },
              { x: b.x, y: b.y + b.h },
            ]
      ctx.beginPath()
      ctx.moveTo(poly[0].x, poly[0].y)
      for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y)
      ctx.closePath()
      ctx.fillStyle = 'rgba(239, 68, 68, 0.22)'
      ctx.fill()
      ctx.lineJoin = 'round'
      ctx.lineWidth = 2.6
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.90)'
      ctx.stroke()
      ctx.lineWidth = 1.5
      ctx.strokeStyle = '#EF4444'
      ctx.stroke()

      let topPt = poly[0]
      for (const pt of poly) {
        if (pt.y < topPt.y || (pt.y === topPt.y && pt.x < topPt.x)) topPt = pt
      }
      const lbl = b.confidence.toFixed(2)
      const pillW = Math.ceil(ctx.measureText(lbl).width) + 6
      const px = Math.max(2, topPt.x - Math.round(pillW / 2))
      const py = Math.max(32, topPt.y - 14)
      ctx.fillStyle = 'rgba(0, 0, 0, 0.78)'
      ctx.fillRect(px, py, pillW, 13)
      ctx.fillStyle = '#FACC15'
      ctx.textAlign = 'left'
      ctx.fillText(lbl, px + 3, py + 10)
    }
    ctx.restore()
  }

  shapes.forEach((sh) => drawShapeOnCtx(ctx, sh))
  if (draftShape) drawShapeOnCtx(ctx, draftShape)

  if (polyPoints && polyPoints.length > 0) {
    ctx.save()
    ctx.strokeStyle = activeColor
    ctx.lineWidth = activeLineWidth
    ctx.setLineDash([5, 4])
    ctx.beginPath()
    ctx.moveTo(polyPoints[0].x, polyPoints[0].y)
    for (let i = 1; i < polyPoints.length; i++) ctx.lineTo(polyPoints[i].x, polyPoints[i].y)
    ctx.stroke()
    ctx.setLineDash([])
    polyPoints.forEach((pt) => {
      ctx.fillStyle = '#FACC15'
      ctx.beginPath()
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2)
      ctx.fill()
    })
    ctx.restore()
  }

  const trimmedFooter = footerNote.trim()
  if (trimmedFooter) {
    ctx.save()
    const barH = 28
    ctx.fillStyle = 'rgba(15, 23, 42, 0.86)'
    ctx.fillRect(0, ctx.canvas.height - barH, ctx.canvas.width, barH)
    ctx.fillStyle = '#FDE047'
    ctx.font = 'bold 12px Arial, sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(`Obs.: ${trimmedFooter}`, 10, ctx.canvas.height - barH / 2)
    ctx.restore()
  }

  if (includeTopBanner && usingCleanBg) {
    const manualBuildings = shapes.filter((sh) => sh.countsAsBuilding).length
    const occurrences = shapes.filter((sh) => !sh.countsAsBuilding).length
    const total = autoBoxes.length + manualBuildings
    ctx.save()
    ctx.fillStyle = 'rgba(0, 0, 0, 0.84)'
    ctx.fillRect(0, 0, ctx.canvas.width, 30)
    ctx.fillStyle = '#FFFFFF'
    ctx.font = 'bold 13px Arial, sans-serif'
    ctx.textAlign = 'left'
    const occTag = occurrences > 0 ? ` • ${occurrences} anotaç.` : ''
    ctx.fillText(
      `Ano ${yearLabel} — Revisado (${autoBoxes.length} auto + ${manualBuildings} edif.${occTag})`,
      10,
      20
    )
    ctx.textAlign = 'right'
    ctx.fillStyle = '#FACC15'
    ctx.fillText(`Total: ${total}`, ctx.canvas.width - 10, 20)
    ctx.restore()
  }
}

/**
 * Renders a historical image composite off-screen (used when propagating manual shapes across subsequent years).
 */
export async function renderCompositeAnnotatedImage(
  bgDataUrl: string,
  yearLabel: string,
  autoBoxes: AutoBoxItem[],
  shapes: ManualAnnotationShape[],
  footerNote: string,
  usingCleanBg: boolean
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth || 960
      canvas.height = img.naturalHeight || 600
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(bgDataUrl)
        return
      }
      drawSceneOnCtx(ctx, img, autoBoxes, shapes, footerNote, yearLabel, usingCleanBg, true)
      resolve(canvas.toDataURL('image/jpeg', 0.92))
    }
    img.onerror = () => resolve(bgDataUrl)
    img.src = bgDataUrl
  })
}

interface ImageAnnotationEditorProps {
  imageUrl: string
  cleanBgUrl?: string
  initialAutoBoxes?: AutoBoxItem[]
  initialShapes?: ManualAnnotationShape[]
  initialFooterNote?: string
  yearLabel: string
  title: string
  statsBadge?: string
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  onApply: (
    mergedDataUrl: string,
    finalTotalCount: number,
    remainingAutoBoxes: AutoBoxItem[],
    savedShapes: ManualAnnotationShape[],
    savedFooterNote: string,
    deletedShapeIds: string[]
  ) => void
  onClose: () => void
}

export default function ImageAnnotationEditor({
  imageUrl,
  cleanBgUrl,
  initialAutoBoxes,
  initialShapes,
  initialFooterNote,
  yearLabel,
  title,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onApply,
  onClose,
}: ImageAnnotationEditorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const bgImgRef = useRef<HTMLImageElement | null>(null)
  const labelInputRef = useRef<HTMLInputElement | null>(null)
  const loadedKeyRef = useRef<string>('')
  const initialShapeIdsRef = useRef<string[]>([])

  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 960, h: 600 })
  const [zoom, setZoom] = useState<number>(100)
  const [tool, setTool] = useState<DrawTool>('eraser')
  const [category, setCategory] = useState<AnnotationCategoryKey>('edificacao')
  const [color, setColor] = useState<string>('#EF4444')
  const [lineWidth, setLineWidth] = useState<number>(3)
  const [customLabel, setCustomLabel] = useState<string>('')
  const [showShapeLabel, setShowShapeLabel] = useState<boolean>(false)
  const [footerNote, setFooterNote] = useState<string>(initialFooterNote || '')
  const [samBusy, setSamBusy] = useState<boolean>(false)
  const [samStatus, setSamStatus] = useState<string>('')

  const [shapes, setShapes] = useState<ManualAnnotationShape[]>(initialShapes || [])
  const [autoBoxes, setAutoBoxes] = useState<AutoBoxItem[]>(initialAutoBoxes || [])
  const [undoStack, setUndoStack] = useState<EditorSnapshot[]>([])
  const [redoStack, setRedoStack] = useState<EditorSnapshot[]>([])
  const [draftShape, setDraftShape] = useState<ManualAnnotationShape | null>(null)
  const [polyPoints, setPolyPoints] = useState<Array<{ x: number; y: number }>>([])
  const isDrawingRef = useRef(false)

  const usingCleanBg = Boolean(cleanBgUrl)
  const activeBgSrc = cleanBgUrl || imageUrl
  const activePreset =
    CATEGORY_PRESETS.find((p) => p.key === category) || CATEGORY_PRESETS[0]

  useEffect(() => {
    const loadKey = `${yearLabel}::${activeBgSrc}`
    if (loadedKeyRef.current === loadKey) return
    loadedKeyRef.current = loadKey

    const startShapes = initialShapes ? [...initialShapes] : []
    initialShapeIdsRef.current = startShapes.map((s) => s.id)
    setShapes(startShapes)
    setAutoBoxes(initialAutoBoxes ? [...initialAutoBoxes] : [])
    setUndoStack([])
    setRedoStack([])
    setDraftShape(null)
    setPolyPoints([])
    setFooterNote(initialFooterNote || '')

    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      bgImgRef.current = img
      setImgSize({ w: img.naturalWidth || 960, h: img.naturalHeight || 600 })
    }
    img.src = activeBgSrc
  }, [yearLabel, activeBgSrc, initialAutoBoxes, initialShapes, initialFooterNote])

  const handleSelectCategory = (preset: CategoryPreset) => {
    setCategory(preset.key)
    setColor(preset.color)
    setShowShapeLabel(preset.defaultShowLabel)
    if (tool === 'eraser') {
      setTool(preset.key === 'observacao' ? 'text' : 'polygon')
    }
  }

  const resolveActiveLabelText = (forTool: ManualAnnotationShape['tool']): string | undefined => {
    const trimmed = customLabel.trim()
    if (forTool === 'text') {
      return trimmed || activePreset.label
    }
    if (!showShapeLabel && !trimmed) return undefined
    return trimmed || activePreset.label
  }

  const manualBuildingCount = shapes.filter((sh) => sh.countsAsBuilding).length
  const occurrenceCount = shapes.filter((sh) => !sh.countsAsBuilding).length
  const totalCount = autoBoxes.length + manualBuildingCount

  useEffect(() => {
    const canvas = canvasRef.current
    const bg = bgImgRef.current
    if (!canvas || !bg) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    drawSceneOnCtx(
      ctx,
      bg,
      autoBoxes,
      shapes,
      footerNote,
      yearLabel,
      usingCleanBg,
      false,
      draftShape,
      polyPoints,
      color,
      lineWidth
    )
  }, [imgSize, shapes, autoBoxes, draftShape, polyPoints, color, lineWidth, footerNote, yearLabel, usingCleanBg])

  const getCanvasPos = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!
    const rect = canvas.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) * canvas.width) / rect.width,
      y: ((e.clientY - rect.top) * canvas.height) / rect.height,
    }
  }

  const commitState = (nextShapes: ManualAnnotationShape[], nextAutoBoxes: AutoBoxItem[]) => {
    setUndoStack((u) => [...u, { shapes, autoBoxes }])
    setRedoStack([])
    setShapes(nextShapes)
    setAutoBoxes(nextAutoBoxes)
  }

  const eraseAt = (pt: { x: number; y: number }) => {
    const isPointInPoly = (p: { x: number; y: number }, poly: Array<{ x: number; y: number }>) => {
      let inside = false
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x,
          yi = poly[i].y
        const xj = poly[j].x,
          yj = poly[j].y
        const intersect =
          yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-9) + xi
        if (intersect) inside = !inside
      }
      return inside
    }
    const nearPolyEdge = (
      p: { x: number; y: number },
      poly: Array<{ x: number; y: number }>,
      tol = 10
    ) => {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]
        const b = poly[(i + 1) % poly.length]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const lenSq = dx * dx + dy * dy
        const t = lenSq > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq)) : 0
        if (Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) <= tol) return true
      }
      return false
    }

    const sIdx = shapes.findIndex((sh) => {
      if (sh.tool === 'text' && sh.points.length >= 1) {
        const p = sh.points[0]
        const estW = Math.max(60, (sh.labelText?.length || 10) * 9)
        return pt.x >= p.x - 10 && pt.x <= p.x + estW + 10 && pt.y >= p.y - 32 && pt.y <= p.y + 10
      }
      if (sh.tool === 'polygon' && sh.points.length >= 3) {
        return isPointInPoly(pt, sh.points) || nearPolyEdge(pt, sh.points, 12)
      }
      if (sh.tool === 'rect' && sh.points.length >= 2) {
        return (
          pt.x >= Math.min(sh.points[0].x, sh.points[1].x) - 8 &&
          pt.x <= Math.max(sh.points[0].x, sh.points[1].x) + 8 &&
          pt.y >= Math.min(sh.points[0].y, sh.points[1].y) - 8 &&
          pt.y <= Math.max(sh.points[0].y, sh.points[1].y) + 8
        )
      }
      if (sh.tool === 'circle' && sh.points.length >= 2) {
        const r = Math.hypot(sh.points[1].x - sh.points[0].x, sh.points[1].y - sh.points[0].y)
        return Math.hypot(pt.x - sh.points[0].x, pt.y - sh.points[0].y) <= r + 10
      }
      return sh.points.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) <= 18)
    })
    if (sIdx !== -1) {
      commitState(
        shapes.filter((_, i) => i !== sIdx),
        autoBoxes
      )
      return
    }

    if (usingCleanBg) {
      const bIdx = autoBoxes.findIndex((b) => {
        if (b.polygon && b.polygon.length >= 3) {
          return isPointInPoly(pt, b.polygon) || nearPolyEdge(pt, b.polygon, 10)
        }
        return pt.x >= b.x - 6 && pt.x <= b.x + b.w + 6 && pt.y >= b.y - 12 && pt.y <= b.y + b.h + 6
      })
      if (bIdx !== -1) {
        commitState(
          shapes,
          autoBoxes.filter((_, i) => i !== bIdx)
        )
      }
    }
  }

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPos(e)
    if (tool === 'eraser') {
      eraseAt(pt)
      return
    }
    if (tool === 'mobilesam') {
      if (samBusy) return
      setSamBusy(true)
      setSamStatus('Preparando MobileSAM ONNX...')
      void segmentClickWithMobileSam(activeBgSrc, pt.x, pt.y, imgSize.w, imgSize.h, setSamStatus)
        .then((res) => {
          if (res && res.polygon.length >= 3) {
            commitState(
              [
                ...shapes,
                {
                  id: `sh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  tool: 'polygon',
                  color,
                  lineWidth,
                  points: res.polygon,
                  category,
                  countsAsBuilding: activePreset.countsAsBuilding,
                  labelText: resolveActiveLabelText('polygon'),
                },
              ],
              autoBoxes
            )
            setSamStatus(`MobileSAM segmentado (IoU ${res.score.toFixed(2)}) — clique no próximo telhado!`)
          } else {
            setSamStatus('Nenhum objeto isolado neste clique — tente clicar no centro do telhado.')
          }
        })
        .catch((err) => {
          setSamStatus(`Erro MobileSAM: ${err instanceof Error ? err.message : String(err)}`)
        })
        .finally(() => {
          setSamBusy(false)
        })
      return
    }
    if (tool === 'text') {
      const labelText = resolveActiveLabelText('text')
      commitState(
        [
          ...shapes,
          {
            id: `sh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tool: 'text',
            color,
            lineWidth,
            points: [pt],
            category,
            countsAsBuilding: false,
            labelText,
          },
        ],
        autoBoxes
      )
      return
    }
    if (tool === 'point') {
      commitState(
        [
          ...shapes,
          {
            id: `sh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            tool: 'point',
            color,
            lineWidth,
            points: [pt],
            category,
            countsAsBuilding: activePreset.countsAsBuilding,
            labelText: resolveActiveLabelText('point'),
          },
        ],
        autoBoxes
      )
      return
    }
    if (tool === 'polygon') {
      setPolyPoints((prev) => [...prev, pt])
      return
    }
    isDrawingRef.current = true
    setDraftShape({
      id: `sh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      tool,
      color,
      lineWidth,
      points: [pt, pt],
      category,
      countsAsBuilding: activePreset.countsAsBuilding,
      labelText: resolveActiveLabelText(tool),
    })
  }

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !draftShape) return
    const pt = getCanvasPos(e)
    if (draftShape.tool === 'freehand') {
      setDraftShape({ ...draftShape, points: [...draftShape.points, pt] })
    } else {
      setDraftShape({ ...draftShape, points: [draftShape.points[0], pt] })
    }
  }

  const handleMouseUp = () => {
    if (!isDrawingRef.current || !draftShape) return
    isDrawingRef.current = false
    commitState([...shapes, draftShape], autoBoxes)
    setDraftShape(null)
  }

  const finishPolygon = () => {
    if (polyPoints.length < 3) {
      setPolyPoints([])
      return
    }
    commitState(
      [
        ...shapes,
        {
          id: `sh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          tool: 'polygon',
          color,
          lineWidth,
          points: polyPoints,
          category,
          countsAsBuilding: activePreset.countsAsBuilding,
          labelText: resolveActiveLabelText('polygon'),
        },
      ],
      autoBoxes
    )
    setPolyPoints([])
  }

  const handleUndo = () => {
    if (undoStack.length === 0) return
    const prev = undoStack[undoStack.length - 1]
    setRedoStack((r) => [...r, { shapes, autoBoxes }])
    setUndoStack((u) => u.slice(0, -1))
    setShapes(prev.shapes)
    setAutoBoxes(prev.autoBoxes)
  }

  const handleRedo = () => {
    if (redoStack.length === 0) return
    const next = redoStack[redoStack.length - 1]
    setUndoStack((u) => [...u, { shapes, autoBoxes }])
    setRedoStack((r) => r.slice(0, -1))
    setShapes(next.shapes)
    setAutoBoxes(next.autoBoxes)
  }

  const handleApplyToReport = () => {
    const canvas = canvasRef.current
    const bg = bgImgRef.current
    if (!canvas || !bg) return

    // Auto-close any unfinished polygon (>= 3 points) so it is NEVER lost on Apply!
    const finalShapes: ManualAnnotationShape[] =
      polyPoints.length >= 3
        ? [
            ...shapes,
            {
              id: `sh_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              tool: 'polygon',
              color,
              lineWidth,
              points: polyPoints,
              category,
              countsAsBuilding: activePreset.countsAsBuilding,
              labelText: resolveActiveLabelText('polygon'),
            },
          ]
        : shapes

    const finalManualBuildings = finalShapes.filter((sh) => sh.countsAsBuilding).length
    const finalTotal = autoBoxes.length + finalManualBuildings

    const remainingIds = new Set(finalShapes.map((s) => s.id))
    const deletedShapeIds = initialShapeIdsRef.current.filter((id) => !remainingIds.has(id))

    const ctx = canvas.getContext('2d')
    if (ctx) {
      drawSceneOnCtx(ctx, bg, autoBoxes, finalShapes, footerNote, yearLabel, usingCleanBg, true)
    }
    const mergedUrl = canvas.toDataURL('image/jpeg', 0.92)
    setPolyPoints([])
    onApply(mergedUrl, finalTotal, autoBoxes, finalShapes, footerNote, deletedShapeIds)
  }

  const toolButtons: Array<{ key: DrawTool; label: string; icon: React.ReactNode }> = [
    { key: 'eraser', label: 'Apagar Segmento/Traço', icon: <Eraser className="w-3.5 h-3.5" /> },
    { key: 'mobilesam', label: 'MobileSAM (1 Clique)', icon: samBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" /> },
    { key: 'text', label: 'Texto / Rótulo', icon: <Type className="w-3.5 h-3.5" /> },
    { key: 'rect', label: 'Retângulo', icon: <Square className="w-3.5 h-3.5" /> },
    { key: 'point', label: 'Ponto', icon: <MapPin className="w-3.5 h-3.5" /> },
    { key: 'polygon', label: 'Polígono', icon: <Pentagon className="w-3.5 h-3.5" /> },
    { key: 'circle', label: 'Círculo', icon: <Circle className="w-3.5 h-3.5" /> },
    { key: 'line', label: 'Linha', icon: <Minus className="w-3.5 h-3.5" /> },
    { key: 'freehand', label: 'Mão Livre', icon: <Pencil className="w-3.5 h-3.5" /> },
  ]

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-900/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-xl max-w-6xl w-full h-[94vh] flex flex-col overflow-hidden shadow-2xl border border-slate-300"
      >
        <div className="bg-[#0F3D5E] text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="font-bold flex flex-wrap items-center gap-2">
            <span>{title}</span>
            <span className="bg-white/15 px-2 py-0.5 rounded text-amber-300">
              Total Edif.: {totalCount} ({autoBoxes.length} auto + {manualBuildingCount} manuais)
              {occurrenceCount > 0 ? ` • ${occurrenceCount} ocorrência(s)/rótulo(s)` : ''}
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {[100, 150, 200, 300].map((z) => (
              <button
                key={z}
                onClick={() => setZoom(z)}
                className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                  zoom === z ? 'bg-[#0079C1] text-white' : 'bg-white/10 hover:bg-white/20'
                }`}
              >
                {z}%
              </button>
            ))}
            <button
              disabled={!hasPrev}
              onClick={onPrev}
              className="ml-1 px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40"
            >
              ← Anterior
            </button>
            <button
              disabled={!hasNext}
              onClick={onNext}
              className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 disabled:opacity-40"
            >
              Próximo →
            </button>
            <button
              onClick={onClose}
              className="ml-1 px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white inline-flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" /> Fechar
            </button>
          </div>
        </div>

        {/* Row 1: Drawing tools + colors + Undo/Redo + Apply */}
        <div className="bg-slate-100 border-b border-slate-200 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-1">
            {toolButtons.map((tb) => (
              <button
                key={tb.key}
                onClick={() => {
                  setTool(tb.key)
                  setPolyPoints([])
                  if (tb.key === 'text') {
                    setTimeout(() => labelInputRef.current?.focus(), 20)
                  }
                }}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-semibold transition ${
                  tool === tb.key
                    ? tb.key === 'eraser'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : tb.key === 'mobilesam'
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-[#0079C1] text-white border-[#0079C1]'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {tb.icon}
                <span>{tb.label}</span>
              </button>
            ))}

            {tool === 'polygon' && polyPoints.length >= 3 && (
              <button
                onClick={finishPolygon}
                className="px-2.5 py-1 rounded bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-700"
              >
                Fechar Polígono ({polyPoints.length})
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              {['#EF4444', '#F97316', '#FACC15', '#A855F7', '#EC4899', '#22D3EE', '#22C55E', '#FFFFFF'].map((c) => (
                <button
                  key={c}
                  onClick={() => setColor(c)}
                  style={{ backgroundColor: c }}
                  className={`w-4 h-4 rounded-full border-2 ${
                    color === c ? 'border-[#0F3D5E] scale-110' : 'border-slate-400'
                  }`}
                />
              ))}
            </div>

            <select
              value={lineWidth}
              onChange={(e) => setLineWidth(Number(e.target.value))}
              className="text-[11px] border border-slate-300 rounded px-1.5 py-1 bg-white"
            >
              <option value={2}>Fina (2px)</option>
              <option value={3}>Média (3px)</option>
              <option value={5}>Grossa (5px)</option>
            </select>

            <button
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 text-[11px]"
            >
              <Undo2 className="w-3.5 h-3.5" /> Desfazer
            </button>
            <button
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 text-[11px]"
            >
              <Redo2 className="w-3.5 h-3.5" /> Refazer
            </button>
            <button
              onClick={handleApplyToReport}
              className="inline-flex items-center gap-1 px-3 py-1 rounded bg-[#00897B] hover:bg-[#007568] text-white font-bold text-[11px]"
            >
              <Check className="w-3.5 h-3.5" /> Aplicar no Relatório (Total: {totalCount})
            </button>
          </div>
        </div>

        {/* Row 2: Class / Occurrence type + Custom Label */}
        <div className="bg-slate-50 border-b border-slate-200 px-3 py-1.5 flex flex-wrap items-center gap-2 text-[11px] shrink-0">
          <span className="font-bold text-slate-600">Tipo do desenho:</span>
          <div className="flex flex-wrap items-center gap-1">
            {CATEGORY_PRESETS.map((preset) => (
              <button
                key={preset.key}
                onClick={() => handleSelectCategory(preset)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold transition ${
                  category === preset.key
                    ? 'bg-[#0F3D5E] text-white border-[#0F3D5E]'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
                title={
                  preset.countsAsBuilding
                    ? 'Soma +1 na contagem de edificações'
                    : 'Anotação de ocorrência (não altera a contagem de edificações)'
                }
              >
                <span
                  className="w-2.5 h-2.5 rounded-full border border-slate-500/40"
                  style={{ backgroundColor: preset.color }}
                />
                <span>{preset.shortLabel}</span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <input
              ref={labelInputRef}
              type="text"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              placeholder={`Texto do rótulo (padrão: ${activePreset.label})...`}
              className="w-56 border border-slate-300 rounded px-2 py-0.5 bg-white text-[11px] text-slate-800 focus:outline-none focus:border-[#0079C1]"
            />
            <label className="inline-flex items-center gap-1 text-[10px] text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showShapeLabel}
                onChange={(e) => setShowShapeLabel(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Rotular forma</span>
            </label>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-slate-900 p-3 flex items-start justify-center">
          <canvas
            ref={canvasRef}
            width={imgSize.w}
            height={imgSize.h}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onDoubleClick={() => {
              if (tool === 'polygon') finishPolygon()
            }}
            style={{
              width: zoom === 100 ? 'auto' : `${zoom}%`,
              height: zoom === 100 ? 'auto' : undefined,
              maxWidth: zoom === 100 ? '100%' : 'none',
              maxHeight: zoom === 100 ? '100%' : 'none',
              cursor:
                tool === 'eraser'
                  ? 'pointer'
                  : tool === 'text'
                  ? 'text'
                  : 'crosshair',
            }}
            className="rounded shadow-lg border border-slate-700 bg-black"
          />
        </div>

        <div className="bg-slate-100 border-t border-slate-200 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 shrink-0">
          <div className="flex items-center gap-2 flex-1 min-w-[260px]">
            <span className="font-bold text-slate-700 shrink-0">Observação na imagem:</span>
            <input
              type="text"
              value={footerNote}
              onChange={(e) => setFooterNote(e.target.value)}
              placeholder="Opcional — ex.: Constatado despejo de entulho e cercamento recente na porção oeste..."
              className="flex-1 border border-slate-300 rounded px-2 py-0.5 bg-white text-[11px] text-slate-800 focus:outline-none focus:border-[#0079C1]"
            />
          </div>
          <span className="text-[10px] text-slate-500">
            {tool === 'mobilesam'
              ? samStatus || 'Clique 1x no centro de qualquer telhado, galpão, desmatamento ou entulho (MobileSAM ONNX ~15ms/clique).'
              : tool === 'eraser'
              ? 'Clique sobre qualquer segmento automático, forma ou rótulo para apagar.'
              : tool === 'text'
              ? 'Clique na imagem para inserir o rótulo de texto.'
              : tool === 'polygon'
              ? 'Clique nos vértices e depois em Fechar Polígono (ou direto em Aplicar no Relatório).'
              : 'Arraste sobre a imagem para vetorizar.'}
          </span>
        </div>
      </div>
    </div>
  )
}
