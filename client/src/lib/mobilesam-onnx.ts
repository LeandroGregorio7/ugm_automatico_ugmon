import {
  DEFAULT_DETECTION_OPTIONS,
  extractComponentPolygon,
  extractDrawnPolygons,
  loadImage,
  renderAnnotatedDetectionImage,
  type DetectedBuilding,
  type DetectionOptions,
  type DrawnPolygonRegion,
  type ImageDetectionResult,
} from '@/lib/building-detector'

const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.17.3/dist/ort.min.js'
const ORT_WASM_PATHS = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.17.3/dist/'

const MODEL_SOURCES = [
  {
    name: 'enzim/MobileSAM-ONNX',
    encoder: 'https://huggingface.co/enzim/MobileSAM-ONNX/resolve/main/encoder.onnx',
    decoder: 'https://huggingface.co/enzim/MobileSAM-ONNX/resolve/main/decoder.onnx',
  },
  {
    name: 'aletrn/sam-quantized',
    encoder:
      'https://huggingface.co/aletrn/sam-quantized/resolve/main/machine_learning_models/mobile_sam.encoder.onnx',
    decoder:
      'https://huggingface.co/aletrn/sam-quantized/resolve/main/machine_learning_models/mobile_sam.decoder.onnx',
  },
]

interface MobileSamRuntime {
  ort: any
  encoderSession: any
  decoderSession: any
  encoderInputName: string
  encoderOutputName: string
}

interface RoiCropBox {
  x0: number
  y0: number
  w: number
  h: number
}

interface CachedMobileSamEmbedding {
  key: string
  origW: number
  origH: number
  crop: RoiCropBox
  scale: number
  scaledW: number
  scaledH: number
  embeddingTensor: any
}

let runtimePromise: Promise<MobileSamRuntime> | null = null
const embeddingCache: CachedMobileSamEmbedding[] = []

/**
 * Yields control back to the browser event loop so React repaints progress banners,
 * Log de Processamento remains clickable, and Chrome never flags the tab as unresponsive.
 */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function disposeTensorSafe(t: any): void {
  try {
    if (t && typeof t.dispose === 'function') t.dispose()
  } catch {
    // ignore
  }
}

function makeKey(dataUrl: string, crop?: RoiCropBox): string {
  const cTag = crop
    ? `${Math.round(crop.x0)},${Math.round(crop.y0)},${Math.round(crop.w)},${Math.round(crop.h)}`
    : 'full'
  return `${dataUrl.length}::${dataUrl.slice(0, 48)}::${dataUrl.slice(-48)}::${cTag}`
}

function loadOrtScript(): Promise<any> {
  const w = window as unknown as { ort?: any }
  if (w.ort) return Promise.resolve(w.ort)
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = ORT_CDN
    s.onload = () => (w.ort ? resolve(w.ort) : reject(new Error('ONNX Runtime Web não carregou.')))
    s.onerror = () => reject(new Error('Falha ao baixar ONNX Runtime Web da CDN.'))
    document.head.appendChild(s)
  })
}

async function fetchModelWithCache(
  url: string,
  label: string,
  onStatus?: (msg: string) => void
): Promise<ArrayBuffer> {
  const cacheName = 'ugmon-mobilesam-onnx-v1'
  try {
    if ('caches' in window) {
      const cache = await caches.open(cacheName)
      const cached = await cache.match(url)
      if (cached) {
        onStatus?.(`Carregando ${label} do cache local...`)
        return await cached.arrayBuffer()
      }
      onStatus?.(`Baixando ${label} (cache único)...`)
      const resp = await fetch(url)
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const clone = resp.clone()
      const buf = await resp.arrayBuffer()
      void cache.put(url, clone)
      return buf
    }
  } catch {
    // Fallback to direct fetch if Cache API unavailable
  }
  onStatus?.(`Baixando ${label}...`)
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`HTTP ${resp.status} ao baixar ${label}`)
  return await resp.arrayBuffer()
}

/**
 * Loads MobileSAM ONNX (encoder + Meta's original SAM decoder) via ONNX Runtime Web WASM.
 * Configured specifically for GitHub Pages (numThreads = 1, simd = true — zero SharedArrayBuffer issues!).
 */
export async function ensureMobileSamLoaded(
  onStatus?: (msg: string) => void
): Promise<MobileSamRuntime> {
  if (runtimePromise) return runtimePromise

  runtimePromise = (async () => {
    try {
      onStatus?.('Iniciando ONNX Runtime Web (CPU/WASM)...')
      await yieldToUi()
      const ort = await loadOrtScript()
      ort.env.wasm.numThreads = 1
      ort.env.wasm.simd = true
      ort.env.wasm.wasmPaths = ORT_WASM_PATHS

      let lastErr: unknown = null
      for (const src of MODEL_SOURCES) {
        try {
          const encBuf = await fetchModelWithCache(src.encoder, 'MobileSAM Encoder (~28MB)', onStatus)
          const decBuf = await fetchModelWithCache(src.decoder, 'MobileSAM Decoder (~16MB)', onStatus)

          onStatus?.('Inicializando sessões MobileSAM ONNX...')
          await yieldToUi()
          const encoderSession = await ort.InferenceSession.create(new Uint8Array(encBuf), {
            executionProviders: ['wasm'],
          })
          const decoderSession = await ort.InferenceSession.create(new Uint8Array(decBuf), {
            executionProviders: ['wasm'],
          })

          const encoderInputName = encoderSession.inputNames?.[0] || 'images'
          const encoderOutputName = encoderSession.outputNames?.[0] || 'image_embeddings'

          onStatus?.('MobileSAM pronto! Clique em qualquer edificação ou objeto.')
          return {
            ort,
            encoderSession,
            decoderSession,
            encoderInputName,
            encoderOutputName,
          }
        } catch (err) {
          lastErr = err
        }
      }
      throw lastErr || new Error('Não foi possível carregar os arquivos ONNX do MobileSAM.')
    } catch (err) {
      runtimePromise = null
      throw err
    }
  })()

  return runtimePromise
}

/**
 * Encodes an image (or high-res ROI crop) ONCE at 1024x1024 and caches the embedding.
 * Explicitly disposes input tensors & evicted cache embeddings to prevent WASM RAM leaks on 25MB+ Google Earth exports.
 */
async function getOrComputeMobileSamEmbedding(
  dataUrl: string,
  onStatus?: (msg: string) => void,
  roiCrop?: RoiCropBox,
  preloadedImg?: HTMLImageElement
): Promise<{ runtime: MobileSamRuntime; entry: CachedMobileSamEmbedding }> {
  const runtime = await ensureMobileSamLoaded(onStatus)
  const key = makeKey(dataUrl, roiCrop)
  const hit = embeddingCache.find((e) => e.key === key)
  if (hit) return { runtime, entry: hit }

  onStatus?.('Codificando imagem no MobileSAM (1x por imagem, ~2s)...')
  await yieldToUi()

  const img = preloadedImg || (await loadImage(dataUrl))
  const origW = img.naturalWidth || img.width || 960
  const origH = img.naturalHeight || img.height || 600

  const crop: RoiCropBox = roiCrop
    ? {
        x0: Math.max(0, Math.min(origW - 16, Math.floor(roiCrop.x0))),
        y0: Math.max(0, Math.min(origH - 16, Math.floor(roiCrop.y0))),
        w: Math.max(16, Math.min(origW - Math.max(0, Math.floor(roiCrop.x0)), Math.ceil(roiCrop.w))),
        h: Math.max(16, Math.min(origH - Math.max(0, Math.floor(roiCrop.y0)), Math.ceil(roiCrop.h))),
      }
    : { x0: 0, y0: 0, w: origW, h: origH }

  const SAM_SIZE = 1024
  const scale = SAM_SIZE / Math.max(crop.w, crop.h)
  const scaledW = Math.max(1, Math.min(SAM_SIZE, Math.round(crop.w * scale)))
  const scaledH = Math.max(1, Math.min(SAM_SIZE, Math.round(crop.h * scale)))

  const canvas = document.createElement('canvas')
  canvas.width = SAM_SIZE
  canvas.height = SAM_SIZE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas indisponível para MobileSAM.')
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, SAM_SIZE, SAM_SIZE)
  // Draw directly from full-res source ROI into 1024x1024 encoder canvas
  ctx.drawImage(img, crop.x0, crop.y0, crop.w, crop.h, 0, 0, scaledW, scaledH)

  const imgData = ctx.getImageData(0, 0, SAM_SIZE, SAM_SIZE).data
  const plane = SAM_SIZE * SAM_SIZE
  const float32Data = new Float32Array(3 * plane)

  for (let y = 0; y < scaledH; y++) {
    const rowOff = y * SAM_SIZE
    for (let x = 0; x < scaledW; x++) {
      const idx = rowOff + x
      const p4 = idx * 4
      float32Data[idx] = (imgData[p4] - 123.675) / 58.395
      float32Data[plane + idx] = (imgData[p4 + 1] - 116.28) / 57.12
      float32Data[2 * plane + idx] = (imgData[p4 + 2] - 103.53) / 57.375
    }
  }

  // Release canvas backing store immediately
  canvas.width = 1
  canvas.height = 1

  await yieldToUi()
  const inputTensor = new runtime.ort.Tensor('float32', float32Data, [1, 3, SAM_SIZE, SAM_SIZE])
  let embeddingTensor: any
  try {
    const results = await runtime.encoderSession.run({ [runtime.encoderInputName]: inputTensor })
    embeddingTensor = results[runtime.encoderOutputName]
  } finally {
    disposeTensorSafe(inputTensor)
  }

  const entry: CachedMobileSamEmbedding = {
    key,
    origW,
    origH,
    crop,
    scale,
    scaledW,
    scaledH,
    embeddingTensor,
  }
  embeddingCache.push(entry)
  // Keep max 3 embeddings in memory and dispose evicted WASM tensors cleanly
  while (embeddingCache.length > 3) {
    const evicted = embeddingCache.shift()
    if (evicted) disposeTensorSafe(evicted.embeddingTensor)
  }
  return { runtime, entry }
}

/**
 * Encodes a single high-res tile crop WITHOUT retaining it in the global cache.
 * Caller MUST call disposeTensorSafe(entry.embeddingTensor) in a finally block!
 * Used by multi-tile zoomed-out auto-detection so 4-9 tiles never accumulate WASM RAM.
 */
async function computeDisposableMobileSamEmbedding(
  runtime: MobileSamRuntime,
  img: HTMLImageElement,
  roiCrop: RoiCropBox
): Promise<CachedMobileSamEmbedding> {
  const origW = img.naturalWidth || img.width || 960
  const origH = img.naturalHeight || img.height || 600
  const crop: RoiCropBox = {
    x0: Math.max(0, Math.min(origW - 16, Math.floor(roiCrop.x0))),
    y0: Math.max(0, Math.min(origH - 16, Math.floor(roiCrop.y0))),
    w: Math.max(16, Math.min(origW - Math.max(0, Math.floor(roiCrop.x0)), Math.ceil(roiCrop.w))),
    h: Math.max(16, Math.min(origH - Math.max(0, Math.floor(roiCrop.y0)), Math.ceil(roiCrop.h))),
  }

  const SAM_SIZE = 1024
  const scale = SAM_SIZE / Math.max(crop.w, crop.h)
  const scaledW = Math.max(1, Math.min(SAM_SIZE, Math.round(crop.w * scale)))
  const scaledH = Math.max(1, Math.min(SAM_SIZE, Math.round(crop.h * scale)))

  const canvas = document.createElement('canvas')
  canvas.width = SAM_SIZE
  canvas.height = SAM_SIZE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas indisponível para MobileSAM.')
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, SAM_SIZE, SAM_SIZE)
  ctx.drawImage(img, crop.x0, crop.y0, crop.w, crop.h, 0, 0, scaledW, scaledH)

  const imgData = ctx.getImageData(0, 0, SAM_SIZE, SAM_SIZE).data
  const plane = SAM_SIZE * SAM_SIZE
  const float32Data = new Float32Array(3 * plane)

  for (let y = 0; y < scaledH; y++) {
    const rowOff = y * SAM_SIZE
    for (let x = 0; x < scaledW; x++) {
      const idx = rowOff + x
      const p4 = idx * 4
      float32Data[idx] = (imgData[p4] - 123.675) / 58.395
      float32Data[plane + idx] = (imgData[p4 + 1] - 116.28) / 57.12
      float32Data[2 * plane + idx] = (imgData[p4 + 2] - 103.53) / 57.375
    }
  }

  canvas.width = 1
  canvas.height = 1

  await yieldToUi()
  const inputTensor = new runtime.ort.Tensor('float32', float32Data, [1, 3, SAM_SIZE, SAM_SIZE])
  let embeddingTensor: any
  try {
    const results = await runtime.encoderSession.run({ [runtime.encoderInputName]: inputTensor })
    embeddingTensor = results[runtime.encoderOutputName]
  } finally {
    disposeTensorSafe(inputTensor)
  }

  return {
    key: 'disposable_tile',
    origW,
    origH,
    crop,
    scale,
    scaledW,
    scaledH,
    embeddingTensor,
  }
}

/**
 * Connected-component flood fill at click point using optional reusable typed arrays
 * (prevents allocating tens of megabytes inside tight loops).
 */
function extractConnectedMaskAtClick(
  maskData: Float32Array | Uint8Array,
  mw: number,
  mh: number,
  seedX: number,
  seedY: number,
  scratch?: { visited: Uint8Array; queue: Int32Array; stamp: number }
): { xs: number[]; ys: number[]; minX: number; minY: number; maxX: number; maxY: number } | null {
  const sx = Math.max(0, Math.min(mw - 1, Math.round(seedX)))
  const sy = Math.max(0, Math.min(mh - 1, Math.round(seedY)))

  let startX = -1
  let startY = -1
  for (let r = 0; r <= 8 && startX === -1; r++) {
    for (let dy = -r; dy <= r && startX === -1; dy++) {
      for (let dx = -r; dx <= r && startX === -1; dx++) {
        const nx = sx + dx
        const ny = sy + dy
        if (nx >= 0 && nx < mw && ny >= 0 && ny < mh && maskData[ny * mw + nx] > 0) {
          startX = nx
          startY = ny
        }
      }
    }
  }
  if (startX === -1) return null

  const total = mw * mh
  let visited: Uint8Array
  let queue: Int32Array
  let stamp = 1
  if (scratch && scratch.visited.length >= total && scratch.queue.length >= total) {
    visited = scratch.visited
    queue = scratch.queue
    stamp = scratch.stamp
  } else {
    visited = new Uint8Array(total)
    queue = new Int32Array(total)
  }

  let head = 0
  let tail = 0
  const startIdx = startY * mw + startX
  queue[tail++] = startIdx
  visited[startIdx] = stamp

  const xs: number[] = []
  const ys: number[] = []
  let minX = startX
  let maxX = startX
  let minY = startY
  let maxY = startY

  while (head < tail) {
    const idx = queue[head++]
    const y = Math.floor(idx / mw)
    const x = idx - y * mw
    xs.push(x)
    ys.push(y)
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y

    if (x > 0) {
      const nIdx = idx - 1
      if (visited[nIdx] !== stamp && maskData[nIdx] > 0) {
        visited[nIdx] = stamp
        queue[tail++] = nIdx
      }
    }
    if (x + 1 < mw) {
      const nIdx = idx + 1
      if (visited[nIdx] !== stamp && maskData[nIdx] > 0) {
        visited[nIdx] = stamp
        queue[tail++] = nIdx
      }
    }
    if (y > 0) {
      const nIdx = idx - mw
      if (visited[nIdx] !== stamp && maskData[nIdx] > 0) {
        visited[nIdx] = stamp
        queue[tail++] = nIdx
      }
    }
    if (y + 1 < mh) {
      const nIdx = idx + mw
      if (visited[nIdx] !== stamp && maskData[nIdx] > 0) {
        visited[nIdx] = stamp
        queue[tail++] = nIdx
      }
    }
  }

  return { xs, ys, minX, minY, maxX, maxY }
}

// ============================================================================
// ARCHITECTURAL ORTHOGONALIZATION (90° Rectangles & Crisp L/T/U Roof Footprints)
// ============================================================================

function computeConvexHull(pts: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  if (pts.length <= 3) return pts
  const sorted = [...pts].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y))
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

  const lower: Array<{ x: number; y: number }> = []
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop()
    }
    lower.push(p)
  }
  const upper: Array<{ x: number; y: number }> = []
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop()
    }
    upper.push(p)
  }
  lower.pop()
  upper.pop()
  return lower.concat(upper)
}

interface ObbResult {
  angle: number
  minU: number
  maxU: number
  minV: number
  maxV: number
  area: number
  corners: Array<{ x: number; y: number }>
}

function computeMinimumAreaObb(hull: Array<{ x: number; y: number }>): ObbResult {
  const evalAngle = (angle: number): ObbResult => {
    const ca = Math.cos(angle)
    const sa = Math.sin(angle)
    let minU = Infinity
    let maxU = -Infinity
    let minV = Infinity
    let maxV = -Infinity
    for (const p of hull) {
      const u = p.x * ca + p.y * sa
      const v = -p.x * sa + p.y * ca
      if (u < minU) minU = u
      if (u > maxU) maxU = u
      if (v < minV) minV = v
      if (v > maxV) maxV = v
    }
    const w = Math.max(1, maxU - minU)
    const h = Math.max(1, maxV - minV)
    const toWorld = (u: number, v: number) => ({
      x: u * ca - v * sa,
      y: u * sa + v * ca,
    })
    return {
      angle,
      minU,
      maxU,
      minV,
      maxV,
      area: w * h,
      corners: [
        toWorld(minU, minV),
        toWorld(maxU, minV),
        toWorld(maxU, maxV),
        toWorld(minU, maxV),
      ],
    }
  }

  let best = evalAngle(0)
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]
    const b = hull[(i + 1) % hull.length]
    const dx = b.x - a.x
    const dy = b.y - a.y
    if (dx * dx + dy * dy < 1e-4) continue
    let ang = Math.atan2(dy, dx) % (Math.PI / 2)
    if (ang < 0) ang += Math.PI / 2
    const cand = evalAngle(ang)
    if (cand.area < best.area) best = cand
  }
  return best
}

function traceOrthogonalGridBoundary(
  grid: Uint8Array,
  gw: number,
  gh: number
): Array<{ gx: number; gy: number }> | null {
  const nextMap = new Map<string, Array<{ x: number; y: number }>>()
  const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
    const k = `${x1},${y1}`
    const arr = nextMap.get(k)
    if (arr) arr.push({ x: x2, y: y2 })
    else nextMap.set(k, [{ x: x2, y: y2 }])
  }

  const isOcc = (x: number, y: number) => x >= 0 && x < gw && y >= 0 && y < gh && grid[y * gw + x] === 1

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (!isOcc(x, y)) continue
      if (!isOcc(x, y - 1)) addEdge(x, y, x + 1, y)
      if (!isOcc(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1)
      if (!isOcc(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1)
      if (!isOcc(x - 1, y)) addEdge(x, y + 1, x, y)
    }
  }

  const used = new Set<string>()
  let bestLoop: Array<{ gx: number; gy: number }> = []
  let bestArea = 0

  for (const [startKey, targets] of nextMap.entries()) {
    for (const firstTarget of targets) {
      const firstEdgeKey = `${startKey}->${firstTarget.x},${firstTarget.y}`
      if (used.has(firstEdgeKey)) continue

      const [sx, sy] = startKey.split(',').map(Number)
      const loop: Array<{ gx: number; gy: number }> = [{ gx: sx, gy: sy }]
      let curX = firstTarget.x
      let curY = firstTarget.y
      used.add(firstEdgeKey)

      let guard = 0
      while ((curX !== sx || curY !== sy) && guard++ < gw * gh * 4 + 20) {
        loop.push({ gx: curX, gy: curY })
        const cKey = `${curX},${curY}`
        const outs = nextMap.get(cKey)
        if (!outs || outs.length === 0) break
        let chosen: { x: number; y: number } | null = null
        for (const o of outs) {
          const eKey = `${cKey}->${o.x},${o.y}`
          if (!used.has(eKey)) {
            chosen = o
            used.add(eKey)
            break
          }
        }
        if (!chosen) break
        curX = chosen.x
        curY = chosen.y
      }

      if (loop.length >= 4 && curX === sx && curY === sy) {
        let a2 = 0
        for (let i = 0; i < loop.length; i++) {
          const p = loop[i]
          const q = loop[(i + 1) % loop.length]
          a2 += p.gx * q.gy - q.gx * p.gy
        }
        const area = Math.abs(a2) * 0.5
        if (area > bestArea) {
          bestArea = area
          bestLoop = loop
        }
      }
    }
  }

  if (bestLoop.length < 4) return null

  const simplified: Array<{ gx: number; gy: number }> = []
  const n = bestLoop.length
  for (let i = 0; i < n; i++) {
    const prev = bestLoop[(i - 1 + n) % n]
    const curr = bestLoop[i]
    const next = bestLoop[(i + 1) % n]
    const dx1 = curr.gx - prev.gx
    const dy1 = curr.gy - prev.gy
    const dx2 = next.gx - curr.gx
    const dy2 = next.gy - curr.gy
    if (dx1 * dy2 - dy1 * dx2 !== 0) {
      simplified.push(curr)
    }
  }
  return simplified.length >= 4 ? simplified : null
}

export function orthogonalizeBuildingMask(
  xs: number[],
  ys: number[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): { polygon: Array<{ x: number; y: number }>; rectangularity: number; obbArea: number } {
  const step = xs.length > 6000 ? Math.ceil(xs.length / 4000) : 1
  const pts: Array<{ x: number; y: number }> = []
  for (let i = 0; i < xs.length; i += step) {
    pts.push({ x: xs[i], y: ys[i] })
  }
  const hull = computeConvexHull(pts)
  if (hull.length < 3) {
    return {
      polygon: extractComponentPolygon(xs, ys, minX, minY, maxX, maxY),
      rectangularity: 0.5,
      obbArea: Math.max(1, (maxX - minX + 1) * (maxY - minY + 1)),
    }
  }

  const obb = computeMinimumAreaObb(hull)
  const rectangularity = Math.min(1, xs.length / Math.max(1, obb.area))

  if (rectangularity >= 0.68 || xs.length < 140) {
    return { polygon: obb.corners, rectangularity, obbArea: obb.area }
  }

  if (rectangularity >= 0.42) {
    const ca = Math.cos(obb.angle)
    const sa = Math.sin(obb.angle)
    const wu = Math.max(1, obb.maxU - obb.minU)
    const hv = Math.max(1, obb.maxV - obb.minV)
    const cellSize = Math.max(5, Math.min(wu, hv) / 5.5, Math.max(wu, hv) / 14)
    const gw = Math.max(3, Math.min(18, Math.round(wu / cellSize)))
    const gh = Math.max(3, Math.min(18, Math.round(hv / cellSize)))
    const cellW = wu / gw
    const cellH = hv / gh
    const cellArea = Math.max(1, cellW * cellH)

    const counts = new Float32Array(gw * gh)
    for (let i = 0; i < xs.length; i++) {
      const u = xs[i] * ca + ys[i] * sa - obb.minU
      const v = -xs[i] * sa + ys[i] * ca - obb.minV
      const gx = Math.max(0, Math.min(gw - 1, Math.floor(u / cellW)))
      const gy = Math.max(0, Math.min(gh - 1, Math.floor(v / cellH)))
      counts[gy * gw + gx] += 1
    }

    const grid = new Uint8Array(gw * gh)
    for (let i = 0; i < gw * gh; i++) {
      if (counts[i] >= cellArea * 0.34) grid[i] = 1
    }

    const closed = new Uint8Array(grid)
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        if (grid[y * gw + x] === 1) continue
        let nOcc = 0
        if (x > 0 && grid[y * gw + (x - 1)]) nOcc++
        if (x + 1 < gw && grid[y * gw + (x + 1)]) nOcc++
        if (y > 0 && grid[(y - 1) * gw + x]) nOcc++
        if (y + 1 < gh && grid[(y + 1) * gw + x]) nOcc++
        if (nOcc >= 3) closed[y * gw + x] = 1
      }
    }

    const loop = traceOrthogonalGridBoundary(closed, gw, gh)
    if (loop && loop.length >= 4 && loop.length <= 20) {
      const worldPoly = loop.map(({ gx, gy }) => {
        const u = obb.minU + gx * cellW
        const v = obb.minV + gy * cellH
        return {
          x: u * ca - v * sa,
          y: u * sa + v * ca,
        }
      })
      return { polygon: worldPoly, rectangularity, obbArea: obb.area }
    }
    return { polygon: obb.corners, rectangularity, obbArea: obb.area }
  }

  return {
    polygon: extractComponentPolygon(xs, ys, minX, minY, maxX, maxY),
    rectangularity,
    obbArea: obb.area,
  }
}

/**
 * Interactive MobileSAM (1-Click Roof/Object Segmentation):
 * Decodes strictly at <= 1024px (entry.scaledW x entry.scaledH) instead of raw 8K orig_im_size,
 * preventing 600MB WASM OOM crashes on high-resolution Google Earth Pro exports while keeping 100% precision!
 */
export async function segmentClickWithMobileSam(
  dataUrl: string,
  clickX: number,
  clickY: number,
  canvasW: number,
  canvasH: number,
  onStatus?: (msg: string) => void,
  regionViewport?: { x: number; y: number; w: number; h: number }
): Promise<{ polygon: Array<{ x: number; y: number }>; score: number; areaPx: number } | null> {
  let roiCrop: RoiCropBox | undefined
  let preloadedImg: HTMLImageElement | undefined
  if (
    regionViewport &&
    regionViewport.w > 0.04 &&
    regionViewport.h > 0.04 &&
    (regionViewport.w < 0.96 || regionViewport.h < 0.96)
  ) {
    preloadedImg = await loadImage(dataUrl)
    const ow = preloadedImg.naturalWidth || preloadedImg.width || canvasW
    const oh = preloadedImg.naturalHeight || preloadedImg.height || canvasH
    // Quantize crop to 2% grid so consecutive clicks in the same zoomed area reuse the cached embedding (~15ms/click!)
    const qx = Math.max(0, Math.floor(regionViewport.x * 50) / 50)
    const qy = Math.max(0, Math.floor(regionViewport.y * 50) / 50)
    const qw = Math.min(1 - qx, Math.ceil(regionViewport.w * 50) / 50)
    const qh = Math.min(1 - qy, Math.ceil(regionViewport.h * 50) / 50)
    roiCrop = { x0: qx * ow, y0: qy * oh, w: qw * ow, h: qh * oh }
  }

  const { runtime, entry } = await getOrComputeMobileSamEmbedding(dataUrl, onStatus, roiCrop, preloadedImg)
  const { ort, decoderSession } = runtime

  const origClickX = (clickX / Math.max(1, canvasW)) * entry.origW
  const origClickY = (clickY / Math.max(1, canvasH)) * entry.origH
  const samX = (origClickX - entry.crop.x0) * entry.scale
  const samY = (origClickY - entry.crop.y0) * entry.scale

  // CRITICAL MEMORY FIX: always decode at <= 1024px (scaledH x scaledW), NEVER raw 4K/8K origH x origW!
  const decH = entry.scaledH
  const decW = entry.scaledW

  const pointCoords = new ort.Tensor('float32', new Float32Array([samX, samY, 0, 0]), [1, 2, 2])
  const pointLabels = new ort.Tensor('float32', new Float32Array([1, -1]), [1, 2])
  const maskInput = new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256])
  const hasMaskInput = new ort.Tensor('float32', new Float32Array([0]), [1])
  const origImSize = new ort.Tensor('float32', new Float32Array([decH, decW]), [2])

  onStatus?.('Decodificando máscara MobileSAM (~15ms)...')
  await yieldToUi()

  let results: Record<string, any> = {}
  try {
    results = await decoderSession.run({
      image_embeddings: entry.embeddingTensor,
      point_coords: pointCoords,
      point_labels: pointLabels,
      mask_input: maskInput,
      has_mask_input: hasMaskInput,
      orig_im_size: origImSize,
    })
    const maskTensor = results.masks || results[decoderSession.outputNames[0]]
    const iouTensor = results.iou_predictions || results[decoderSession.outputNames[1]]

    const dims: number[] = maskTensor.dims
    const mh = dims[dims.length - 2] || decH
    const mw = dims[dims.length - 1] || decW
    const maskData = maskTensor.data as Float32Array
    const score = iouTensor?.data?.[0] ? Number(iouTensor.data[0]) : 0.85

    const seedMx = (samX / Math.max(1, decW)) * mw
    const seedMy = (samY / Math.max(1, decH)) * mh

    const comp = extractConnectedMaskAtClick(maskData, mw, mh, seedMx, seedMy)
    if (!comp || comp.xs.length < 15) return null
    if (comp.xs.length > mw * mh * 0.45) return null

    const { polygon: orthoPoly } = orthogonalizeBuildingMask(
      comp.xs,
      comp.ys,
      comp.minX,
      comp.minY,
      comp.maxX,
      comp.maxY
    )
    const cropOffCanvasX = (entry.crop.x0 / Math.max(1, entry.origW)) * canvasW
    const cropOffCanvasY = (entry.crop.y0 / Math.max(1, entry.origH)) * canvasH
    const sx = ((entry.crop.w / Math.max(1, entry.origW)) * canvasW) / mw
    const sy = ((entry.crop.h / Math.max(1, entry.origH)) * canvasH) / mh

    return {
      polygon: orthoPoly.map((p) => ({
        x: Math.max(0, Math.min(canvasW - 1, cropOffCanvasX + p.x * sx)),
        y: Math.max(0, Math.min(canvasH - 1, cropOffCanvasY + p.y * sy)),
      })),
      score,
      areaPx: Math.round(comp.xs.length * sx * sy),
    }
  } finally {
    disposeTensorSafe(pointCoords)
    disposeTensorSafe(pointLabels)
    disposeTensorSafe(maskInput)
    disposeTensorSafe(hasMaskInput)
    disposeTensorSafe(origImSize)
    for (const k of Object.keys(results)) {
      disposeTensorSafe(results[k])
    }
  }
}

// ============================================================================
// AUTOMATIC MOBILESAM BUILDING DETECTION (High-Res Safe + Smart ROI Focus)
// ============================================================================

function pointInHull(px: number, py: number, hull: Array<[number, number]>): boolean {
  let inside = false
  for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) {
    const xi = hull[i][0]
    const yi = hull[i][1]
    const xj = hull[j][0]
    const yj = hull[j][1]
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function isVegetationRgb(r: number, g: number, b: number): boolean {
  const exg = (2 * g - r - b) / 255
  if (exg > 0.045) return true
  if (g > r + 6 && g > b + 6 && g < 195) return true
  return false
}

function isBorderStrokeRgb(r: number, g: number, b: number, borderColor: string): boolean {
  if (borderColor === 'cyan') return g >= 130 && b >= 140 && r <= 120 && b - r >= 45
  if (borderColor === 'yellow') return r >= 180 && g >= 165 && b <= 95
  if (borderColor === 'red') return r >= 175 && g <= 80 && b <= 80
  return false
}

function classifyRoofColor(avgR: number, avgG: number, avgB: number): 'branco' | 'cinza' | 'laranja' {
  const luma = 0.299 * avgR + 0.587 * avgG + 0.114 * avgB
  const maxC = Math.max(avgR, avgG, avgB)
  const minC = Math.min(avgR, avgG, avgB)
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0
  if (avgR > avgG + 12 && avgR > avgB + 20 && sat > 0.16) return 'laranja'
  if (luma >= 155 && sat < 0.22) return 'branco'
  return 'cinza'
}

/**
 * Automatic MobileSAM Building Detection (Memory-Safe for 25MB+ 4K/8K Google Earth Pro Exports):
 * - Automatically focuses the 1024x1024 MobileSAM Encoder directly onto the full-resolution ROI crop
 *   (so high-res Google Earth exports deliver sharper segmentation instead of crashing!)
 * - Decodes strictly at <= 1024px (64x less RAM than raw 8K orig_im_size!)
 * - Reuses flood-fill typed arrays & explicitly disposes every ONNX tensor (zero memory leak!)
 * - Yields to browser UI every 2 prompts (browser & Log de Processamento never freeze!)
 */
export interface MergeableAutoBox {
  x: number
  y: number
  w: number
  h: number
  confidence: number
  polygon?: Array<{ x: number; y: number }>
}

/**
 * Merges newly detected boxes into existing ones without duplicating overlapping roofs.
 * Checks both bounding-box IoU and centroid proximity so tiled or accumulative scans sum cleanly.
 */
export function mergeAutoBoxesDeduplicated<T extends MergeableAutoBox>(
  existing: T[],
  incoming: T[]
): { merged: T[]; addedCount: number } {
  const merged: T[] = [...existing]
  let addedCount = 0

  for (const cand of incoming) {
    const cx = cand.x + cand.w * 0.5
    const cy = cand.y + cand.h * 0.5
    const candArea = Math.max(1, cand.w * cand.h)
    let isDup = false

    for (const prev of merged) {
      const ix0 = Math.max(cand.x, prev.x)
      const iy0 = Math.max(cand.y, prev.y)
      const ix1 = Math.min(cand.x + cand.w, prev.x + prev.w)
      const iy1 = Math.min(cand.y + cand.h, prev.y + prev.h)
      const iw = Math.max(0, ix1 - ix0)
      const ih = Math.max(0, iy1 - iy0)
      const inter = iw * ih
      if (inter > 0) {
        const prevArea = Math.max(1, prev.w * prev.h)
        const union = candArea + prevArea - inter
        const iou = inter / Math.max(1, union)
        const minOverlap = inter / Math.max(1, Math.min(candArea, prevArea))
        if (iou >= 0.28 || minOverlap >= 0.48) {
          isDup = true
          break
        }
      }
      const px = prev.x + prev.w * 0.5
      const py = prev.y + prev.h * 0.5
      const minSide = Math.min(Math.max(cand.w, cand.h), Math.max(prev.w, prev.h))
      if (Math.hypot(cx - px, cy - py) <= Math.max(5, minSide * 0.42)) {
        isDup = true
        break
      }
    }

    if (!isDup) {
      merged.push(cand)
      addedCount++
    }
  }

  return { merged, addedCount }
}

function isBurnedOrDarkGround(r: number, g: number, b: number, luma: number): boolean {
  if (luma < 86) return true
  const maxC = Math.max(r, g, b)
  const minC = Math.min(r, g, b)
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0
  if (luma < 104 && sat < 0.20) return true
  return false
}

function isBareSoilRgb(r: number, g: number, b: number, luma: number): boolean {
  // Cerrado DF reddish-brown / ochre plowed fields, dirt roads, cleared lots
  if (luma < 158 && r > g + 5 && g > b + 5 && r - b >= 14 && r - b <= 88 && r < 198) {
    return true
  }
  return false
}

interface ActiveRoiBox {
  poly?: DrawnPolygonRegion
  minX: number
  minY: number
  maxX: number
  maxY: number
  area: number
}

/**
 * Runs one high-resolution Roof-Seeded MobileSAM pass on a specific crop of the full-res image.
 * Stage 1 (roof seed finding) executes on the tile's OWN high-res pixels (<= 1024px) rather than
 * a downscaled overview, so even tiny houses on zoomed-out polygons are resolved sharply!
 */
async function runMobileSamRoofPassOnCrop(params: {
  runtime: MobileSamRuntime
  dataUrl: string
  img: HTMLImageElement
  crop: RoiCropBox
  targetW: number
  targetH: number
  targetScale: number
  activeRois: ActiveRoiBox[]
  polygons: DrawnPolygonRegion[]
  hasPolyMask: boolean
  borderColor: string
  options: DetectionOptions
  coveredTarget: Uint8Array
  buildings: DetectedBuilding[]
  yearLabel: string
  tileTag: string
  disposeEmbeddingAfter: boolean
  maxSeedsForPass: number
  isTiledPass: boolean
  onStatus?: (msg: string) => void
}): Promise<number> {
  const {
    runtime,
    dataUrl,
    img,
    crop,
    targetW,
    targetH,
    targetScale,
    activeRois,
    polygons,
    hasPolyMask,
    borderColor,
    options,
    coveredTarget,
    buildings,
    yearLabel,
    tileTag,
    disposeEmbeddingAfter,
    maxSeedsForPass,
    isTiledPass,
    onStatus,
  } = params

  const origW = img.naturalWidth || img.width || targetW
  const origH = img.naturalHeight || img.height || targetH
  const clampedCrop: RoiCropBox = {
    x0: Math.max(0, Math.min(origW - 16, Math.floor(crop.x0))),
    y0: Math.max(0, Math.min(origH - 16, Math.floor(crop.y0))),
    w: Math.max(16, Math.min(origW - Math.max(0, Math.floor(crop.x0)), Math.ceil(crop.w))),
    h: Math.max(16, Math.min(origH - Math.max(0, Math.floor(crop.y0)), Math.ceil(crop.h))),
  }

  // Render this tile at native detail up to 1024px for crisp roof-seed detection
  const SAM_SIZE = 1024
  const tileScale = SAM_SIZE / Math.max(clampedCrop.w, clampedCrop.h)
  const tileW = Math.max(16, Math.min(SAM_SIZE, Math.round(clampedCrop.w * tileScale)))
  const tileH = Math.max(16, Math.min(SAM_SIZE, Math.round(clampedCrop.h * tileScale)))

  const tileCanvas = document.createElement('canvas')
  tileCanvas.width = tileW
  tileCanvas.height = tileH
  const tCtx = tileCanvas.getContext('2d', { willReadFrequently: true })
  if (!tCtx) return 0
  tCtx.drawImage(
    img,
    clampedCrop.x0,
    clampedCrop.y0,
    clampedCrop.w,
    clampedCrop.h,
    0,
    0,
    tileW,
    tileH
  )
  const tileRgba = tCtx.getImageData(0, 0, tileW, tileH).data
  tileCanvas.width = 1
  tileCanvas.height = 1

  const tileLuma = new Float32Array(tileW * tileH)
  for (let i = 0; i < tileW * tileH; i++) {
    const p4 = i * 4
    tileLuma[i] = 0.299 * tileRgba[p4] + 0.587 * tileRgba[p4 + 1] + 0.114 * tileRgba[p4 + 2]
  }

  // O(1) integral image on the HIGH-RES tile pixels
  const integ = new Float64Array((tileW + 1) * (tileH + 1))
  for (let y = 0; y < tileH; y++) {
    let rowSum = 0
    const rowOff = (y + 1) * (tileW + 1)
    const prevOff = y * (tileW + 1)
    for (let x = 0; x < tileW; x++) {
      rowSum += tileLuma[y * tileW + x]
      integ[rowOff + x + 1] = integ[prevOff + x + 1] + rowSum
    }
  }
  const boxMeanTileLuma = (cx: number, cy: number, rad: number): number => {
    const x0 = Math.max(0, cx - rad)
    const y0 = Math.max(0, cy - rad)
    const x1 = Math.min(tileW - 1, cx + rad)
    const y1 = Math.min(tileH - 1, cy + rad)
    const area = Math.max(1, (x1 - x0 + 1) * (y1 - y0 + 1))
    const s =
      integ[(y1 + 1) * (tileW + 1) + (x1 + 1)] -
      integ[y0 * (tileW + 1) + (x1 + 1)] -
      integ[(y1 + 1) * (tileW + 1) + x0] +
      integ[y0 * (tileW + 1) + x0]
    return s / area
  }

  const tileToTargetX = (clampedCrop.w / Math.max(1, tileW)) * targetScale
  const tileToTargetY = (clampedCrop.h / Math.max(1, tileH)) * targetScale
  const offTargetX = clampedCrop.x0 * targetScale
  const offTargetY = clampedCrop.y0 * targetScale

  interface TileSeed {
    dx: number
    dy: number
    tx: number
    ty: number
    roiIdx: number
    priority: number
  }
  const rawSeeds: TileSeed[] = []
  const scanStep = 4
  const bgRad = isTiledPass ? 22 : 18

  for (let dy = 4; dy <= tileH - 5; dy += scanStep) {
    const ty = Math.max(0, Math.min(targetH - 1, Math.round(offTargetY + dy * tileToTargetY)))
    for (let dx = 4; dx <= tileW - 5; dx += scanStep) {
      const tx = Math.max(0, Math.min(targetW - 1, Math.round(offTargetX + dx * tileToTargetX)))
      if (coveredTarget[ty * targetW + tx] === 1) continue

      let roiIdx = -1
      for (let rIdx = 0; rIdx < activeRois.length; rIdx++) {
        const roi = activeRois[rIdx]
        if (tx < roi.minX || tx > roi.maxX || ty < roi.minY || ty > roi.maxY) continue
        if (!roi.poly || pointInHull(tx, ty, roi.poly.hull)) {
          roiIdx = rIdx
          break
        }
      }
      if (roiIdx === -1) continue

      let rSum = 0
      let gSum = 0
      let bSum = 0
      let vegHits = 0
      let borderHits = 0
      let cnt = 0
      for (let oy = -1; oy <= 1; oy++) {
        const py = dy + oy
        if (py < 0 || py >= tileH) continue
        for (let ox = -1; ox <= 1; ox++) {
          const px = dx + ox
          if (px < 0 || px >= tileW) continue
          const p4 = (py * tileW + px) * 4
          const r = tileRgba[p4]
          const g = tileRgba[p4 + 1]
          const b = tileRgba[p4 + 2]
          if (isBorderStrokeRgb(r, g, b, borderColor)) borderHits++
          if (isVegetationRgb(r, g, b)) vegHits++
          rSum += r
          gSum += g
          bSum += b
          cnt++
        }
      }
      if (cnt === 0 || borderHits > 0 || vegHits > 2) continue

      const r = rSum / cnt
      const g = gSum / cnt
      const b = bSum / cnt
      const luma = 0.299 * r + 0.587 * g + 0.114 * b

      if (isBurnedOrDarkGround(r, g, b, luma)) continue

      const bgLuma = boxMeanTileLuma(dx, dy, bgRad)
      const localContrast = luma - bgLuma

      const maxC = Math.max(r, g, b)
      const minC = Math.min(r, g, b)
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0

      // Roof Type 1: Bright white / metallic / fiber-cement roof (highest priority!)
      const isBrightRoof = luma >= 136 && sat < 0.28 && localContrast >= 10
      // Roof Type 2: Crisp light-gray / concrete slab roof
      const isGrayRoof = luma >= 114 && sat < 0.20 && localContrast >= 15
      // Roof Type 3: Distinct terracotta / clay tile roof (telhado de barro — brighter & sharper than dull plowed soil)
      const isCeramicRoof =
        r >= 135 && r > g + 14 && r > b + 28 && sat >= 0.22 && localContrast >= 14

      if (!isBrightRoof && !isGrayRoof && !isCeramicRoof) continue
      if (isBareSoilRgb(r, g, b, luma) && localContrast < 24) continue

      const score =
        localContrast * 2.4 +
        (isBrightRoof ? 65 : isGrayRoof ? 42 : 30) +
        Math.max(0, luma - 115) * 0.5
      rawSeeds.push({ dx, dy, tx, ty, roiIdx, priority: score })
    }
  }

  if (rawSeeds.length === 0) return 0

  // NMS in tile coordinates (so small nearby houses in a high-res tile each keep their own seed!)
  rawSeeds.sort((a, b) => b.priority - a.priority)
  const candidates: TileSeed[] = []
  const nmsRad = isTiledPass ? 12 : 10
  const nmsRadSq = nmsRad * nmsRad
  for (const s of rawSeeds) {
    let tooClose = false
    for (const kept of candidates) {
      const ex = s.dx - kept.dx
      const ey = s.dy - kept.dy
      if (ex * ex + ey * ey < nmsRadSq) {
        tooClose = true
        break
      }
    }
    if (!tooClose) {
      candidates.push(s)
      if (candidates.length >= maxSeedsForPass) break
    }
  }

  if (candidates.length === 0) return 0

  onStatus?.(`MobileSAM ${tileTag} (${yearLabel}): codificando recorte...`)
  await yieldToUi()

  let entry: CachedMobileSamEmbedding
  if (disposeEmbeddingAfter) {
    entry = await computeDisposableMobileSamEmbedding(runtime, img, clampedCrop)
  } else {
    const res = await getOrComputeMobileSamEmbedding(dataUrl, onStatus, clampedCrop, img)
    entry = res.entry
  }

  const { ort, decoderSession } = runtime
  const decH = entry.scaledH
  const decW = entry.scaledW
  const decTotal = decW * decH

  const maskInput = new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256])
  const hasMaskInput = new ort.Tensor('float32', new Float32Array([0]), [1])
  const origImSize = new ort.Tensor('float32', new Float32Array([decH, decW]), [2])
  const pointLabels = new ort.Tensor('float32', new Float32Array([1, -1]), [1, 2])

  const scratch = {
    visited: new Uint8Array(decTotal),
    queue: new Int32Array(decTotal),
    stamp: 1,
  }

  // Allow smaller roofs when scanning wide/zoomed-out polygons via high-res tiles!
  const userMinArea = options.minAreaPx || DEFAULT_DETECTION_OPTIONS.minAreaPx
  const minAreaTarget = isTiledPass ? Math.max(10, Math.min(userMinArea, 18)) : Math.max(14, userMinArea)
  const maxAreaOpt = options.maxAreaPx || DEFAULT_DETECTION_OPTIONS.maxAreaPx
  const minRect = Math.max(0.40, options.minRectangularity ?? 0.44)
  const minConf = Math.max(0.45, options.minConfidence ?? 0.56)
  const enabledColors = options.enabledColors || DEFAULT_DETECTION_OPTIONS.enabledColors!

  let addedHere = 0
  try {
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      if (coveredTarget[c.ty * targetW + c.tx] === 1) continue

      if (i % 3 === 0) {
        onStatus?.(`MobileSAM ${tileTag} (${yearLabel}): telhado ${i + 1}/${candidates.length}...`)
      }
      await yieldToUi()

      const samX = (c.dx / Math.max(1, tileW)) * decW
      const samY = (c.dy / Math.max(1, tileH)) * decH
      if (samX < 0 || samX >= decW || samY < 0 || samY >= decH) continue

      const pointCoords = new ort.Tensor('float32', new Float32Array([samX, samY, 0, 0]), [1, 2, 2])
      let results: Record<string, any> = {}
      try {
        results = await decoderSession.run({
          image_embeddings: entry.embeddingTensor,
          point_coords: pointCoords,
          point_labels: pointLabels,
          mask_input: maskInput,
          has_mask_input: hasMaskInput,
          orig_im_size: origImSize,
        })

        const maskTensor = results.masks || results[decoderSession.outputNames[0]]
        const iouTensor = results.iou_predictions || results[decoderSession.outputNames[1]]
        const dims: number[] = maskTensor.dims
        const mh = dims[dims.length - 2] || decH
        const mw = dims[dims.length - 1] || decW
        const maskData = maskTensor.data as Float32Array
        const iouScore = iouTensor?.data?.[0] ? Number(iouTensor.data[0]) : 0.8

        if (iouScore < minConf) continue

        scratch.stamp++
        if (scratch.stamp >= 250) {
          scratch.visited.fill(0)
          scratch.stamp = 1
        }

        const seedMx = (samX / Math.max(1, decW)) * mw
        const seedMy = (samY / Math.max(1, decH)) * mh
        const comp = extractConnectedMaskAtClick(
          maskData,
          mw,
          mh,
          seedMx,
          seedMy,
          mw * mh <= decTotal ? scratch : undefined
        )
        if (!comp || comp.xs.length < 14) continue

        const maskToTileX = tileW / Math.max(1, mw)
        const maskToTileY = tileH / Math.max(1, mh)
        const cropScaleToTargetX = (entry.crop.w / Math.max(1, mw)) * targetScale
        const cropScaleToTargetY = (entry.crop.h / Math.max(1, mh)) * targetScale
        const cropOffTargetX = entry.crop.x0 * targetScale
        const cropOffTargetY = entry.crop.y0 * targetScale

        const areaTarget = comp.xs.length * cropScaleToTargetX * cropScaleToTargetY
        const roi = activeRois[c.roiIdx]
        // Strict building size cap: prevents MobileSAM from grabbing entire fenced lots, plowed fields (roças), or burned patches!
        const maxAllowedArea = Math.min(maxAreaOpt, roi.area * 0.045, targetW * targetH * 0.025, 11000)

        if (areaTarget < minAreaTarget || areaTarget > maxAllowedArea) continue

        let overlapCount = 0
        let vegCount = 0
        let burnedCount = 0
        let soilCount = 0
        let rSum = 0
        let gSum = 0
        let bSum = 0
        let sampleCount = 0
        let txSum = 0
        let tySum = 0
        let dxSum = 0
        let dySum = 0

        const sampleStride = comp.xs.length > 2500 ? Math.ceil(comp.xs.length / 1500) : 1
        for (let k = 0; k < comp.xs.length; k += sampleStride) {
          const tx = Math.max(0, Math.min(targetW - 1, Math.round(cropOffTargetX + comp.xs[k] * cropScaleToTargetX)))
          const ty = Math.max(0, Math.min(targetH - 1, Math.round(cropOffTargetY + comp.ys[k] * cropScaleToTargetY)))
          if (coveredTarget[ty * targetW + tx] === 1) overlapCount++

          const tpx = Math.max(0, Math.min(tileW - 1, Math.round(comp.xs[k] * maskToTileX)))
          const tpy = Math.max(0, Math.min(tileH - 1, Math.round(comp.ys[k] * maskToTileY)))
          const p4 = (tpy * tileW + tpx) * 4
          const r = tileRgba[p4]
          const g = tileRgba[p4 + 1]
          const b = tileRgba[p4 + 2]
          const lum = tileLuma[tpy * tileW + tpx]
          if (isVegetationRgb(r, g, b)) vegCount++
          if (isBurnedOrDarkGround(r, g, b, lum)) burnedCount++
          if (isBareSoilRgb(r, g, b, lum)) soilCount++
          rSum += r
          gSum += g
          bSum += b
          txSum += tx
          tySum += ty
          dxSum += tpx
          dySum += tpy
          sampleCount++
        }
        if (sampleCount === 0) continue
        if (overlapCount / sampleCount > 0.30) continue
        if (vegCount / sampleCount > 0.30) continue
        if (burnedCount / sampleCount > 0.38) continue

        const avgR = rSum / sampleCount
        const avgG = gSum / sampleCount
        const avgB = bSum / sampleCount
        const meanLuma = 0.299 * avgR + 0.587 * avgG + 0.114 * avgB
        if (meanLuma < 92) continue

        const centTx = txSum / sampleCount
        const centTy = tySum / sampleCount
        const centDx = dxSum / sampleCount
        const centDy = dySum / sampleCount

        const areaTile = comp.xs.length * maskToTileX * maskToTileY
        const localBg = boxMeanTileLuma(
          Math.round(centDx),
          Math.round(centDy),
          Math.min(44, Math.max(18, Math.round(Math.sqrt(areaTile) * 1.1)))
        )
        const roofPop = meanLuma - localBg
        const soilRatio = soilCount / sampleCount
        // Hard-block plowed Cerrado plots / bare-soil lots (terra vermelha / lote limpo)
        if (soilRatio > 0.35 && roofPop < 20) continue
        if (areaTarget > 1800 && soilRatio > 0.22) continue
        if (areaTarget > 1600 && meanLuma < 145 && roofPop < 22) continue
        if (areaTarget > 750 && roofPop < 14 && meanLuma < 142) continue
        if (roofPop < 6 && meanLuma < 134) continue

        let matchedPoly: DrawnPolygonRegion | undefined
        if (hasPolyMask) {
          matchedPoly = polygons.find((p) => pointInHull(centTx, centTy, p.hull))
          if (!matchedPoly) continue
        }

        const roofType = classifyRoofColor(avgR, avgG, avgB)
        if (!enabledColors[roofType]) continue

        const { polygon: orthoMaskPoly, rectangularity } = orthogonalizeBuildingMask(
          comp.xs,
          comp.ys,
          comp.minX,
          comp.minY,
          comp.maxX,
          comp.maxY
        )
        if (rectangularity < minRect) continue

        const polyTarget = orthoMaskPoly.map((p) => ({
          x: Math.max(0, Math.min(targetW - 1, cropOffTargetX + p.x * cropScaleToTargetX)),
          y: Math.max(0, Math.min(targetH - 1, cropOffTargetY + p.y * cropScaleToTargetY)),
        }))

        let bMinX = targetW
        let bMinY = targetH
        let bMaxX = 0
        let bMaxY = 0
        for (const p of polyTarget) {
          if (p.x < bMinX) bMinX = p.x
          if (p.x > bMaxX) bMaxX = p.x
          if (p.y < bMinY) bMinY = p.y
          if (p.y > bMaxY) bMaxY = p.y
        }
        const bw = Math.max(2, bMaxX - bMinX)
        const bh = Math.max(2, bMaxY - bMinY)

        const aspect = Math.max(bw / bh, bh / bw)
        if (aspect > 6.5) continue

        // Extra centroid/IoU dedup against buildings already added in adjacent overlapping tiles
        const candBld: DetectedBuilding = {
          cx: centTx / targetW,
          cy: centTy / targetH,
          relCx: matchedPoly
            ? (centTx - matchedPoly.bbox[0]) / Math.max(1, matchedPoly.bbox[2] - matchedPoly.bbox[0])
            : undefined,
          relCy: matchedPoly
            ? (centTy - matchedPoly.bbox[1]) / Math.max(1, matchedPoly.bbox[3] - matchedPoly.bbox[1])
            : undefined,
          x: bMinX,
          y: bMinY,
          w: bw,
          h: bh,
          area: Math.round(areaTarget),
          rectangularity,
          roofType,
          confidence: Number(
            Math.min(0.99, Math.max(0.5, iouScore * 0.72 + rectangularity * 0.18 + Math.min(0.1, roofPop / 250))).toFixed(3)
          ),
          polygonIndex: matchedPoly?.index,
          polygon: polyTarget,
        }

        const { addedCount } = mergeAutoBoxesDeduplicated(buildings, [candBld])
        if (addedCount === 0) continue

        for (let k = 0; k < comp.xs.length; k++) {
          const tx = Math.max(0, Math.min(targetW - 1, Math.round(cropOffTargetX + comp.xs[k] * cropScaleToTargetX)))
          const ty = Math.max(0, Math.min(targetH - 1, Math.round(cropOffTargetY + comp.ys[k] * cropScaleToTargetY)))
          coveredTarget[ty * targetW + tx] = 1
        }

        buildings.push(candBld)
        addedHere++
      } finally {
        disposeTensorSafe(pointCoords)
        for (const k of Object.keys(results)) {
          disposeTensorSafe(results[k])
        }
      }
    }
  } finally {
    disposeTensorSafe(maskInput)
    disposeTensorSafe(hasMaskInput)
    disposeTensorSafe(origImSize)
    disposeTensorSafe(pointLabels)
    if (disposeEmbeddingAfter) {
      disposeTensorSafe(entry.embeddingTensor)
    }
  }

  return addedHere
}

/**
 * Automatic MobileSAM Building Detection (Zoom-Out Multi-Tile + Anti-Queimada + Memory-Safe):
 * - Automatically splits wide/zoomed-out ROIs into overlapping high-res tiles (2x2 or up to 3x3)
 *   so small roofs in large UGM polygons get 2x-3x higher resolution inside MobileSAM!
 * - Runs roof-seeded prompting on each tile's native pixels, hard-blocking burned areas (queimadas)
 *   and flat bare-soil lots, and disposes each tile's embedding immediately (zero RAM buildup).
 */
export async function detectBuildingsWithMobileSam(
  dataUrl: string,
  yearLabel: string,
  options: DetectionOptions = DEFAULT_DETECTION_OPTIONS,
  onStatus?: (msg: string) => void
): Promise<ImageDetectionResult> {
  onStatus?.(`Preparando imagem ${yearLabel} para MobileSAM...`)
  await yieldToUi()

  const runtime = await ensureMobileSamLoaded(onStatus)
  const img = await loadImage(dataUrl)
  const origW = img.naturalWidth || img.width || 960
  const origH = img.naturalHeight || img.height || 600
  const targetW = Math.min(960, origW)
  const targetScale = targetW / origW
  const targetH = Math.round(origH * targetScale)

  const workCanvas = document.createElement('canvas')
  workCanvas.width = targetW
  workCanvas.height = targetH
  const wCtx = workCanvas.getContext('2d', { willReadFrequently: true })
  if (!wCtx) throw new Error('Canvas indisponível para MobileSAM automático.')
  wCtx.drawImage(img, 0, 0, targetW, targetH)
  const rgba = wCtx.getImageData(0, 0, targetW, targetH).data
  workCanvas.width = 1
  workCanvas.height = 1

  const borderColor = options.borderColor || 'none'
  const polygons: DrawnPolygonRegion[] = extractDrawnPolygons(
    rgba,
    targetW,
    targetH,
    borderColor,
    options.referencePolygons,
    Boolean(options.singlePolygonMode)
  )

  const hasPolyMask = borderColor !== 'none' && polygons.length > 0
  const activeRois: ActiveRoiBox[] = hasPolyMask
    ? polygons.map((p) => ({
        poly: p,
        minX: Math.max(4, Math.floor(p.bbox[0])),
        minY: Math.max(4, Math.floor(p.bbox[1])),
        maxX: Math.min(targetW - 5, Math.ceil(p.bbox[2])),
        maxY: Math.min(targetH - 5, Math.ceil(p.bbox[3])),
        area: Math.max(100, p.areaPx),
      }))
    : [
        {
          minX: 8,
          minY: 8,
          maxX: targetW - 9,
          maxY: Math.floor(targetH * 0.95),
          area: targetW * targetH * 0.95,
        },
      ]

  // Compute union ROI in original full-res coordinates
  let uMinX = targetW
  let uMinY = targetH
  let uMaxX = 0
  let uMaxY = 0
  for (const r of activeRois) {
    if (r.minX < uMinX) uMinX = r.minX
    if (r.minY < uMinY) uMinY = r.minY
    if (r.maxX > uMaxX) uMaxX = r.maxX
    if (r.maxY > uMaxY) uMaxY = r.maxY
  }
  const padX = Math.max(12, Math.round((uMaxX - uMinX) * 0.05))
  const padY = Math.max(12, Math.round((uMaxY - uMinY) * 0.05))
  const roiOrigX0 = Math.max(0, (uMinX - padX) / targetScale)
  const roiOrigY0 = Math.max(0, (uMinY - padY) / targetScale)
  const roiOrigX1 = Math.min(origW, (uMaxX + padX) / targetScale)
  const roiOrigY1 = Math.min(origH, (uMaxY + padY) / targetScale)
  const roiOrigW = Math.max(64, roiOrigX1 - roiOrigX0)
  const roiOrigH = Math.max(64, roiOrigY1 - roiOrigY0)

  // Adaptive overlapping tile grid capped at 2x2 (max 4 tiles) for zoomed-out polygons:
  // 4x pixel area on small roofs while keeping processing fast and never freezing Chrome!
  let cols = 1
  let rows = 1
  if (Math.max(roiOrigW, roiOrigH) > 1150) {
    cols = roiOrigW > 1150 ? 2 : 1
    rows = roiOrigH > 1150 ? 2 : 1
  } else if (hasPolyMask && uMaxX - uMinX > 360 && uMaxY - uMinY > 280) {
    cols = 2
    rows = 2
  }

  const tiles: RoiCropBox[] = []
  if (cols === 1 && rows === 1) {
    tiles.push({ x0: roiOrigX0, y0: roiOrigY0, w: roiOrigW, h: roiOrigH })
  } else {
    const overlap = 0.14
    const stepW = roiOrigW / cols
    const stepH = roiOrigH / rows
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x0 = Math.max(0, roiOrigX0 + c * stepW - (c > 0 ? stepW * overlap : 0))
        const y0 = Math.max(0, roiOrigY0 + r * stepH - (r > 0 ? stepH * overlap : 0))
        const x1 = Math.min(origW, roiOrigX0 + (c + 1) * stepW + (c < cols - 1 ? stepW * overlap : 0))
        const y1 = Math.min(origH, roiOrigY0 + (r + 1) * stepH + (r < rows - 1 ? stepH * overlap : 0))
        const tw = x1 - x0
        const th = y1 - y0
        if (tw < 48 || th < 48) continue
        // Skip tiles that do not intersect any active ROI bounding box
        const tx0 = x0 * targetScale
        const ty0 = y0 * targetScale
        const tx1 = x1 * targetScale
        const ty1 = y1 * targetScale
        const hitsRoi = activeRois.some(
          (roi) => tx1 >= roi.minX && tx0 <= roi.maxX && ty1 >= roi.minY && ty0 <= roi.maxY
        )
        if (hitsRoi) {
          tiles.push({ x0, y0, w: tw, h: th })
        }
      }
    }
  }

  const coveredTarget = new Uint8Array(targetW * targetH)
  const buildings: DetectedBuilding[] = []
  const isTiled = tiles.length > 1

  for (let t = 0; t < tiles.length; t++) {
    const tileTag = isTiled ? `quadrante ${t + 1}/${tiles.length}` : 'Auto'
    await runMobileSamRoofPassOnCrop({
      runtime,
      dataUrl,
      img,
      crop: tiles[t],
      targetW,
      targetH,
      targetScale,
      activeRois,
      polygons,
      hasPolyMask,
      borderColor,
      options,
      coveredTarget,
      buildings,
      yearLabel,
      tileTag,
      disposeEmbeddingAfter: isTiled,
      maxSeedsForPass: isTiled ? 55 : 95,
      isTiledPass: isTiled,
      onStatus,
    })
    await yieldToUi()
  }

  const minConf = Math.max(0.45, options.minConfidence ?? 0.56)
  const perPolygonCounts = polygons.map((poly) => ({
    index: poly.index,
    count: buildings.filter((b) => b.polygonIndex === poly.index).length,
    cx: poly.cx,
    cy: poly.cy,
  }))

  const annotatedDataUrl = await renderAnnotatedDetectionImage(
    dataUrl,
    yearLabel,
    buildings,
    minConf,
    undefined,
    polygons
  )

  return {
    buildings,
    count: buildings.length,
    annotatedDataUrl,
    polygons,
    perPolygonCounts,
  }
}

/**
 * Accumulative Region MobileSAM Detection:
 * Runs high-res MobileSAM ONLY inside a user-framed zoomed-in region (normalized 0..1 viewport)
 * of the full image, respects the full polygon border mask, skips already-detected boxes,
 * and returns ONLY the newly detected buildings already mapped to full-canvas (targetW x targetH) coordinates!
 */
export async function detectBuildingsInRegionWithMobileSam(
  fullDataUrl: string,
  regionViewport: { x: number; y: number; w: number; h: number },
  targetW: number,
  targetH: number,
  yearLabel: string,
  options: DetectionOptions = DEFAULT_DETECTION_OPTIONS,
  onStatus?: (msg: string) => void,
  existingBoxes?: MergeableAutoBox[]
): Promise<DetectedBuilding[]> {
  onStatus?.(`Preparando recorte de alta resolução (${yearLabel})...`)
  await yieldToUi()

  const runtime = await ensureMobileSamLoaded(onStatus)
  const img = await loadImage(fullDataUrl)
  const origW = img.naturalWidth || img.width || targetW
  const origH = img.naturalHeight || img.height || targetH
  const targetScale = targetW / Math.max(1, origW)

  const borderColor = options.borderColor || 'none'
  let polygons: DrawnPolygonRegion[] = []
  if (borderColor !== 'none') {
    const workCanvas = document.createElement('canvas')
    workCanvas.width = targetW
    workCanvas.height = targetH
    const wCtx = workCanvas.getContext('2d', { willReadFrequently: true })
    if (wCtx) {
      wCtx.drawImage(img, 0, 0, targetW, targetH)
      const rgba = wCtx.getImageData(0, 0, targetW, targetH).data
      workCanvas.width = 1
      workCanvas.height = 1
      polygons = extractDrawnPolygons(
        rgba,
        targetW,
        targetH,
        borderColor,
        options.referencePolygons,
        Boolean(options.singlePolygonMode)
      )
    }
  }

  const hasPolyMask = borderColor !== 'none' && polygons.length > 0
  const activeRois: ActiveRoiBox[] = hasPolyMask
    ? polygons.map((p) => ({
        poly: p,
        minX: Math.max(4, Math.floor(p.bbox[0])),
        minY: Math.max(4, Math.floor(p.bbox[1])),
        maxX: Math.min(targetW - 5, Math.ceil(p.bbox[2])),
        maxY: Math.min(targetH - 5, Math.ceil(p.bbox[3])),
        area: Math.max(100, p.areaPx),
      }))
    : [
        {
          minX: 4,
          minY: 4,
          maxX: targetW - 5,
          maxY: targetH - 5,
          area: targetW * targetH,
        },
      ]

  const coveredTarget = new Uint8Array(targetW * targetH)
  if (existingBoxes && existingBoxes.length > 0) {
    for (const b of existingBoxes) {
      const x0 = Math.max(0, Math.floor(b.x))
      const y0 = Math.max(0, Math.floor(b.y))
      const x1 = Math.min(targetW - 1, Math.ceil(b.x + b.w))
      const y1 = Math.min(targetH - 1, Math.ceil(b.y + b.h))
      for (let py = y0; py <= y1; py++) {
        const rowOff = py * targetW
        for (let px = x0; px <= x1; px++) {
          coveredTarget[rowOff + px] = 1
        }
      }
    }
  }

  const crop: RoiCropBox = {
    x0: Math.max(0, Math.min(origW - 32, regionViewport.x * origW)),
    y0: Math.max(0, Math.min(origH - 32, regionViewport.y * origH)),
    w: Math.max(32, Math.min(origW, regionViewport.w * origW)),
    h: Math.max(32, Math.min(origH, regionViewport.h * origH)),
  }

  const newlyDetected: DetectedBuilding[] = []
  await runMobileSamRoofPassOnCrop({
    runtime,
    dataUrl: fullDataUrl,
    img,
    crop,
    targetW,
    targetH,
    targetScale,
    activeRois,
    polygons,
    hasPolyMask,
    borderColor,
    options,
    coveredTarget,
    buildings: newlyDetected,
    yearLabel,
    tileTag: 'Recorte',
    disposeEmbeddingAfter: true,
    maxSeedsForPass: 65,
    isTiledPass: true,
    onStatus,
  })

  return newlyDetected
}
