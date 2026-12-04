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
  Square,
  Undo2,
  X,
} from 'lucide-react'

export type DrawTool = 'point' | 'line' | 'rect' | 'circle' | 'polygon' | 'freehand' | 'eraser'

interface DrawnShape {
  id: string
  tool: Exclude<DrawTool, 'eraser'>
  color: string
  lineWidth: number
  points: Array<{ x: number; y: number }>
}

interface ImageAnnotationEditorProps {
  imageUrl: string
  title: string
  statsBadge?: string
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  onApply: (mergedDataUrl: string, addedShapesCount: number) => void
  onClose: () => void
}

export default function ImageAnnotationEditor({
  imageUrl,
  title,
  statsBadge,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onApply,
  onClose,
}: ImageAnnotationEditorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const bgImgRef = useRef<HTMLImageElement | null>(null)

  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 900, h: 600 })
  const [zoom, setZoom] = useState<number>(150)
  const [tool, setTool] = useState<DrawTool>('rect')
  const [color, setColor] = useState<string>('#EF4444')
  const [lineWidth, setLineWidth] = useState<number>(3)

  const [shapes, setShapes] = useState<DrawnShape[]>([])
  const [redoStack, setRedoStack] = useState<DrawnShape[][]>([])
  const [undoStack, setUndoStack] = useState<DrawnShape[][]>([])
  const [draftShape, setDraftShape] = useState<DrawnShape | null>(null)
  const [polyPoints, setPolyPoints] = useState<Array<{ x: number; y: number }>>([])
  const isDrawingRef = useRef(false)

  // Reset drawings when switching year/image
  useEffect(() => {
    setShapes([])
    setUndoStack([])
    setRedoStack([])
    setDraftShape(null)
    setPolyPoints([])

    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => {
      bgImgRef.current = img
      setImgSize({ w: img.naturalWidth || 900, h: img.naturalHeight || 600 })
    }
    img.src = imageUrl
  }, [imageUrl])

  const drawShapeOnCtx = (ctx: CanvasRenderingContext2D, sh: DrawnShape) => {
    if (sh.points.length === 0) return
    ctx.save()
    ctx.strokeStyle = sh.color
    ctx.fillStyle = sh.color
    ctx.lineWidth = sh.lineWidth
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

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
      ctx.fillStyle = `${sh.color}26`
      ctx.fillRect(x, y, w, h)
      ctx.strokeRect(x, y, w, h)
    } else if (sh.tool === 'circle' && sh.points.length >= 2) {
      const [p1, p2] = [sh.points[0], sh.points[sh.points.length - 1]]
      const r = Math.hypot(p2.x - p1.x, p2.y - p1.y)
      ctx.beginPath()
      ctx.arc(p1.x, p1.y, r, 0, Math.PI * 2)
      ctx.fillStyle = `${sh.color}26`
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
      ctx.fillStyle = `${sh.color}26`
      ctx.fill()
      ctx.stroke()
    }
    ctx.restore()
  }

  // Redraw canvas whenever background, shapes, draft or polygon vertices change
  useEffect(() => {
    const canvas = canvasRef.current
    const bg = bgImgRef.current
    if (!canvas || !bg) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bg, 0, 0, canvas.width, canvas.height)
    shapes.forEach((sh) => drawShapeOnCtx(ctx, sh))
    if (draftShape) drawShapeOnCtx(ctx, draftShape)

    if (polyPoints.length > 0) {
      ctx.save()
      ctx.strokeStyle = color
      ctx.lineWidth = lineWidth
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
  }, [imgSize, shapes, draftShape, polyPoints, color, lineWidth])

  const getCanvasPos = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!
    const rect = canvas.getBoundingClientRect()
    const scaleX = canvas.width / rect.width
    const scaleY = canvas.height / rect.height
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    }
  }

  const pushShapes = (next: DrawnShape[]) => {
    setUndoStack((u) => [...u, shapes])
    setRedoStack([])
    setShapes(next)
  }

  const eraseNear = (pt: { x: number; y: number }) => {
    const hitRadius = 18
    const idx = shapes.findIndex((sh) =>
      sh.points.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) <= hitRadius) ||
      (sh.tool === 'rect' &&
        sh.points.length >= 2 &&
        pt.x >= Math.min(sh.points[0].x, sh.points[1].x) - 6 &&
        pt.x <= Math.max(sh.points[0].x, sh.points[1].x) + 6 &&
        pt.y >= Math.min(sh.points[0].y, sh.points[1].y) - 6 &&
        pt.y <= Math.max(sh.points[0].y, sh.points[1].y) + 6)
    )
    if (idx !== -1) {
      pushShapes(shapes.filter((_, i) => i !== idx))
    }
  }

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPos(e)
    if (tool === 'eraser') {
      eraseNear(pt)
      return
    }
    if (tool === 'point') {
      pushShapes([
        ...shapes,
        { id: String(Date.now()), tool: 'point', color, lineWidth, points: [pt] },
      ])
      return
    }
    if (tool === 'polygon') {
      setPolyPoints((prev) => [...prev, pt])
      return
    }
    isDrawingRef.current = true
    setDraftShape({
      id: String(Date.now()),
      tool,
      color,
      lineWidth,
      points: [pt, pt],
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
    pushShapes([...shapes, draftShape])
    setDraftShape(null)
  }

  const finishPolygon = () => {
    if (polyPoints.length < 3) {
      setPolyPoints([])
      return
    }
    pushShapes([
      ...shapes,
      { id: String(Date.now()), tool: 'polygon', color, lineWidth, points: polyPoints },
    ])
    setPolyPoints([])
  }

  const handleUndo = () => {
    if (undoStack.length === 0) return
    const prev = undoStack[undoStack.length - 1]
    setRedoStack((r) => [...r, shapes])
    setUndoStack((u) => u.slice(0, -1))
    setShapes(prev)
  }

  const handleRedo = () => {
    if (redoStack.length === 0) return
    const next = redoStack[redoStack.length - 1]
    setUndoStack((u) => [...u, shapes])
    setRedoStack((r) => r.slice(0, -1))
    setShapes(next)
  }

  const handleApplyToReport = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const mergedUrl = canvas.toDataURL('image/jpeg', 0.92)
    onApply(mergedUrl, shapes.length)
  }

  const toolButtons: Array<{ key: DrawTool; label: string; icon: React.ReactNode }> = [
    { key: 'point', label: 'Ponto', icon: <MapPin className="w-3.5 h-3.5" /> },
    { key: 'line', label: 'Linha', icon: <Minus className="w-3.5 h-3.5" /> },
    { key: 'rect', label: 'Retângulo', icon: <Square className="w-3.5 h-3.5" /> },
    { key: 'circle', label: 'Círculo', icon: <Circle className="w-3.5 h-3.5" /> },
    { key: 'polygon', label: 'Polígono', icon: <Pentagon className="w-3.5 h-3.5" /> },
    { key: 'freehand', label: 'Mão Livre', icon: <Pencil className="w-3.5 h-3.5" /> },
    { key: 'eraser', label: 'Borracha', icon: <Eraser className="w-3.5 h-3.5" /> },
  ]

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-900/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-xl max-w-6xl w-full h-[92vh] flex flex-col overflow-hidden shadow-2xl border border-slate-300"
      >
        {/* TOP HEADER */}
        <div className="bg-[#0F3D5E] text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="font-bold flex items-center gap-2">
            <span>{title}</span>
            {statsBadge && (
              <span className="bg-white/15 px-2 py-0.5 rounded text-amber-300">{statsBadge}</span>
            )}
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

        {/* DRAWING TOOLBAR */}
        <div className="bg-slate-100 border-b border-slate-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex flex-wrap items-center gap-1">
            {toolButtons.map((tb) => (
              <button
                key={tb.key}
                onClick={() => {
                  setTool(tb.key)
                  setPolyPoints([])
                }}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-semibold transition ${
                  tool === tb.key
                    ? 'bg-[#0079C1] text-white border-[#0079C1]'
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
                Fechar Polígono
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Color swatches */}
            <div className="flex items-center gap-1">
              {['#EF4444', '#FACC15', '#22D3EE', '#22C55E', '#FFFFFF'].map((c) => (
                <button
                  key={c}
                  onClick={() => setColor(c)}
                  style={{ backgroundColor: c }}
                  className={`w-5 h-5 rounded-full border-2 ${
                    color === c ? 'border-[#0F3D5E] scale-110' : 'border-slate-400'
                  }`}
                  title={`Cor ${c}`}
                />
              ))}
            </div>

            <select
              value={lineWidth}
              onChange={(e) => setLineWidth(Number(e.target.value))}
              className="text-[11px] border border-slate-300 rounded px-1.5 py-1 bg-white"
              title="Espessura do traço"
            >
              <option value={2}>Fina (2px)</option>
              <option value={3}>Média (3px)</option>
              <option value={5}>Grossa (5px)</option>
            </select>

            <button
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              title="Desfazer"
            >
              <Undo2 className="w-3.5 h-3.5" /> Desfazer
            </button>
            <button
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              title="Refazer"
            >
              <Redo2 className="w-3.5 h-3.5" /> Refazer
            </button>

            <button
              onClick={handleApplyToReport}
              className="inline-flex items-center gap-1 px-3 py-1 rounded bg-[#00897B] text-white text-xs font-bold hover:bg-[#007568] shadow-sm"
            >
              <Check className="w-3.5 h-3.5" /> Aplicar no Relatório
              {shapes.length > 0 ? ` (+${shapes.length})` : ''}
            </button>
          </div>
        </div>

        {/* INTERACTIVE ZOOMABLE CANVAS */}
        <div className="flex-1 overflow-auto bg-slate-950 p-4 flex items-start justify-start">
          <canvas
            ref={canvasRef}
            width={imgSize.w}
            height={imgSize.h}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onDoubleClick={() => tool === 'polygon' && finishPolygon()}
            style={{ width: `${zoom}%`, maxWidth: 'none', height: 'auto' }}
            className={`mx-auto rounded shadow-lg ${
              tool === 'eraser' ? 'cursor-pointer' : 'cursor-crosshair'
            }`}
          />
        </div>
      </div>
    </div>
  )
}
