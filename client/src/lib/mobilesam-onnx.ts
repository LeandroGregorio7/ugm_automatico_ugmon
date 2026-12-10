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

interface CachedMobileSamEmbedding {
  key: string
  origW: number
  origH: number
  scale: number
  scaledW: number
  scaledH: number
  embeddingTensor: any
}

let runtimePromise: Promise<MobileSamRuntime> | null = null
const embeddingCache: CachedMobileSamEmbedding[] = []

function makeKey(dataUrl: string): string {
  return `${dataUrl.length}::${dataUrl.slice(0, 48)}::${dataUrl.slice(-48)}`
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
 * Encodes an image ONCE at 1024x1024 (SAM standard aspect-preserving zero-padded input) and caches the embedding.
 */
async function getOrComputeMobileSamEmbedding(
  dataUrl: string,
  onStatus?: (msg: string) => void
): Promise<{ runtime: MobileSamRuntime; entry: CachedMobileSamEmbedding }> {
  const runtime = await ensureMobileSamLoaded(onStatus)
  const key = makeKey(dataUrl)
  const hit = embeddingCache.find((e) => e.key === key)
  if (hit) return { runtime, entry: hit }

  onStatus?.('Codificando imagem no MobileSAM (1x por imagem, ~2s)...')
  const img = await loadImage(dataUrl)
  const origW = img.naturalWidth || img.width || 960
  const origH = img.naturalHeight || img.height || 600

  const SAM_SIZE = 1024
  const scale = SAM_SIZE / Math.max(origW, origH)
  const scaledW = Math.round(origW * scale)
  const scaledH = Math.round(origH * scale)

  const canvas = document.createElement('canvas')
  canvas.width = SAM_SIZE
  canvas.height = SAM_SIZE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas indisponível para MobileSAM.')
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, SAM_SIZE, SAM_SIZE)
  ctx.drawImage(img, 0, 0, scaledW, scaledH)

  const imgData = ctx.getImageData(0, 0, SAM_SIZE, SAM_SIZE).data
  const plane = SAM_SIZE * SAM_SIZE
  const float32Data = new Float32Array(3 * plane)

  // SAM ImageNet RGB normalization (only on valid image pixels; zero-pad outside scaledW x scaledH)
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

  const inputTensor = new runtime.ort.Tensor('float32', float32Data, [1, 3, SAM_SIZE, SAM_SIZE])
  const results = await runtime.encoderSession.run({ [runtime.encoderInputName]: inputTensor })
  const embeddingTensor = results[runtime.encoderOutputName]

  const entry: CachedMobileSamEmbedding = {
    key,
    origW,
    origH,
    scale,
    scaledW,
    scaledH,
    embeddingTensor,
  }
  embeddingCache.push(entry)
  if (embeddingCache.length > 8) embeddingCache.shift()
  return { runtime, entry }
}

function extractConnectedMaskAtClick(
  maskData: Float32Array | Uint8Array,
  mw: number,
  mh: number,
  seedX: number,
  seedY: number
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

  const visited = new Uint8Array(mw * mh)
  const queue = new Int32Array(mw * mh)
  let head = 0
  let tail = 0
  const startIdx = startY * mw + startX
  queue[tail++] = startIdx
  visited[startIdx] = 1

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

    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < mw ? idx + 1 : -1,
      y > 0 ? idx - mw : -1,
      y + 1 < mh ? idx + mw : -1,
    ]
    for (const nIdx of neighbors) {
      if (nIdx >= 0 && !visited[nIdx] && maskData[nIdx] > 0) {
        visited[nIdx] = 1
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
  // Test every convex hull edge orientation (exact rotating calipers optimum)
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

/**
 * Traces the outer 90°-orthogonal boundary of an occupied boolean grid (gw x gh)
 * and simplifies collinear segments so L-shaped / T-shaped / U-shaped roofs become razor-sharp 90° polygons.
 */
function traceOrthogonalGridBoundary(
  grid: Uint8Array,
  gw: number,
  gh: number
): Array<{ gx: number; gy: number }> | null {
  // Collect directed boundary edges around occupied cells (clockwise in screen coords)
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
      if (!isOcc(x, y - 1)) addEdge(x, y, x + 1, y) // top edge
      if (!isOcc(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1) // right edge
      if (!isOcc(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1) // bottom edge
      if (!isOcc(x - 1, y)) addEdge(x, y + 1, x, y) // left edge
    }
  }

  // Trace all closed loops and pick the largest (outer boundary)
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
        // Shoelace area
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

  // Remove collinear intermediate vertices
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

/**
 * Converts a MobileSAM pixel mask into a clean architectural orthogonal roof polygon:
 * - Rectangular roofs (rectangularity >= 0.68): exact 4-corner 90° Oriented Bounding Box (OBB)
 * - L / T / U-shaped roofs (0.42 <= rectangularity < 0.68): crisp 90° axis-aligned orthogonal polygon in OBB frame
 * - Fallback for rare irregular/round structures: clean smoothed contour
 */
export function orthogonalizeBuildingMask(
  xs: number[],
  ys: number[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): { polygon: Array<{ x: number; y: number }>; rectangularity: number; obbArea: number } {
  // Subsample points slightly if mask is huge so convex hull is < 1ms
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

  // Case 1: Clean rectangular roof -> exact 4-vertex 90° OBB!
  if (rectangularity >= 0.68 || xs.length < 140) {
    return { polygon: obb.corners, rectangularity, obbArea: obb.area }
  }

  // Case 2: L-shaped / T-shaped / U-shaped roof -> crisp 90° orthogonal polygon in rotated OBB frame!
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

    // 1 pass morphological closing (fill 1-cell notches surrounded by >=3 occupied neighbors)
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

  // Case 3: Truly curved/irregular object -> clean contour
  return {
    polygon: extractComponentPolygon(xs, ys, minX, minY, maxX, maxY),
    rectangularity,
    obbArea: obb.area,
  }
}

/**
 * Interactive MobileSAM (1-Click Roof/Object Segmentation):
 * Encodes image ONCE (~2s in CPU WASM), then decodes each click in ~15ms and orthogonalizes the roof!
 */
export async function segmentClickWithMobileSam(
  dataUrl: string,
  clickX: number,
  clickY: number,
  canvasW: number,
  canvasH: number,
  onStatus?: (msg: string) => void
): Promise<{ polygon: Array<{ x: number; y: number }>; score: number; areaPx: number } | null> {
  const { runtime, entry } = await getOrComputeMobileSamEmbedding(dataUrl, onStatus)
  const { ort, decoderSession } = runtime

  const origClickX = (clickX / Math.max(1, canvasW)) * entry.origW
  const origClickY = (clickY / Math.max(1, canvasH)) * entry.origH
  const samX = origClickX * entry.scale
  const samY = origClickY * entry.scale

  const pointCoords = new ort.Tensor('float32', new Float32Array([samX, samY, 0, 0]), [1, 2, 2])
  const pointLabels = new ort.Tensor('float32', new Float32Array([1, -1]), [1, 2])
  const maskInput = new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256])
  const hasMaskInput = new ort.Tensor('float32', new Float32Array([0]), [1])
  const origImSize = new ort.Tensor('float32', new Float32Array([entry.origH, entry.origW]), [2])

  const feeds: Record<string, any> = {
    image_embeddings: entry.embeddingTensor,
    point_coords: pointCoords,
    point_labels: pointLabels,
    mask_input: maskInput,
    has_mask_input: hasMaskInput,
    orig_im_size: origImSize,
  }

  onStatus?.('Decodificando máscara MobileSAM (~15ms)...')
  const results = await decoderSession.run(feeds)
  const maskTensor = results.masks || results[decoderSession.outputNames[0]]
  const iouTensor = results.iou_predictions || results[decoderSession.outputNames[1]]

  const dims: number[] = maskTensor.dims
  const mh = dims[dims.length - 2] || entry.origH
  const mw = dims[dims.length - 1] || entry.origW
  const maskData = maskTensor.data as Float32Array
  const score = iouTensor?.data?.[0] ? Number(iouTensor.data[0]) : 0.85

  const comp = extractConnectedMaskAtClick(maskData, mw, mh, origClickX, origClickY)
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
  const sx = canvasW / mw
  const sy = canvasH / mh

  return {
    polygon: orthoPoly.map((p) => ({ x: p.x * sx, y: p.y * sy })),
    score,
    areaPx: comp.xs.length,
  }
}

// ============================================================================
// AUTOMATIC MOBILESAM BUILDING DETECTION (Replaces noisy heuristic auto-detect)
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
 * Automatic MobileSAM Building Detection:
 * - Runs MobileSAM Encoder ONCE per image (reuses cached embedding!)
 * - Generates smart non-vegetation prompt points inside active ROI polygon(s)
 * - Runs MobileSAM Decoder (~15ms/point) with online coverage tracking & NMS (zero duplicates!)
 * - Rejects vegetation, tiny noise specks, and giant background ground masks
 * - Orthogonalizes every detected building into a crisp 90° rectangle or L-shape!
 */
export async function detectBuildingsWithMobileSam(
  dataUrl: string,
  yearLabel: string,
  options: DetectionOptions = DEFAULT_DETECTION_OPTIONS,
  onStatus?: (msg: string) => void
): Promise<ImageDetectionResult> {
  const { runtime, entry } = await getOrComputeMobileSamEmbedding(dataUrl, onStatus)
  const { ort, decoderSession } = runtime

  const img = await loadImage(dataUrl)
  const origW = img.naturalWidth || img.width || entry.origW
  const origH = img.naturalHeight || img.height || entry.origH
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
  const activeRois: Array<{
    poly?: DrawnPolygonRegion
    minX: number
    minY: number
    maxX: number
    maxY: number
    area: number
  }> = hasPolyMask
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

  // Build smart non-vegetation candidate prompt points inside each ROI
  interface PromptCandidate {
    tx: number
    ty: number
    roiIdx: number
    priority: number
  }
  const candidates: PromptCandidate[] = []

  for (let rIdx = 0; rIdx < activeRois.length; rIdx++) {
    const roi = activeRois[rIdx]
    const roiW = Math.max(1, roi.maxX - roi.minX)
    const roiH = Math.max(1, roi.maxY - roi.minY)
    // Adaptive grid: ~60-85 candidate slots per ROI, fast (~1.2s total in WASM)
    const step = Math.max(16, Math.min(48, Math.round(Math.sqrt((roiW * roiH) / 78))))

    for (let y = roi.minY + Math.floor(step * 0.5); y <= roi.maxY - 4; y += step) {
      for (let x = roi.minX + Math.floor(step * 0.5); x <= roi.maxX - 4; x += step) {
        if (roi.poly && !pointInHull(x, y, roi.poly.hull)) continue

        // Sample 5x5 patch around (x, y) to filter out vegetation, deep shadows & border strokes
        let rSum = 0
        let gSum = 0
        let bSum = 0
        let vegHits = 0
        let borderHits = 0
        let count = 0
        for (let dy = -2; dy <= 2; dy++) {
          const py = y + dy
          if (py < 0 || py >= targetH) continue
          for (let dx = -2; dx <= 2; dx++) {
            const px = x + dx
            if (px < 0 || px >= targetW) continue
            const p4 = (py * targetW + px) * 4
            const r = rgba[p4]
            const g = rgba[p4 + 1]
            const b = rgba[p4 + 2]
            if (isBorderStrokeRgb(r, g, b, borderColor)) borderHits++
            if (isVegetationRgb(r, g, b)) vegHits++
            rSum += r
            gSum += g
            bSum += b
            count++
          }
        }
        if (count === 0 || borderHits > 0) continue
        if (vegHits / count > 0.45) continue

        const avgR = rSum / count
        const avgG = gSum / count
        const avgB = bSum / count
        const luma = 0.299 * avgR + 0.587 * avgG + 0.114 * avgB
        if (luma < 44) continue // skip deep shadows

        // Prioritize bright roofs (white/metallic/terracotta/light concrete) so main buildings are decoded first
        const terracottaBonus = avgR > avgG + 14 && avgR > avgB + 22 ? 45 : 0
        const brightBonus = luma > 135 ? (luma - 110) * 0.7 : 0
        candidates.push({
          tx: x,
          ty: y,
          roiIdx: rIdx,
          priority: luma + terracottaBonus + brightBonus,
        })
      }
    }
  }

  // Highest-priority roof points first, capped at 90 decoder calls/image (~1.5s max!)
  candidates.sort((a, b) => b.priority - a.priority)
  const maxPrompts = Math.min(90, candidates.length)

  // Shared static decoder tensors (reused across all prompt calls!)
  const maskInput = new ort.Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256])
  const hasMaskInput = new ort.Tensor('float32', new Float32Array([0]), [1])
  const origImSize = new ort.Tensor('float32', new Float32Array([entry.origH, entry.origW]), [2])
  const pointLabels = new ort.Tensor('float32', new Float32Array([1, -1]), [1, 2])

  const coveredTarget = new Uint8Array(targetW * targetH)
  const minAreaTarget = Math.max(45, options.minAreaPx || DEFAULT_DETECTION_OPTIONS.minAreaPx)
  const maxAreaOpt = options.maxAreaPx || DEFAULT_DETECTION_OPTIONS.maxAreaPx
  const minRect = Math.max(0.42, options.minRectangularity ?? 0.44)
  const minConf = Math.max(0.46, options.minConfidence ?? 0.56)
  const enabledColors = options.enabledColors || DEFAULT_DETECTION_OPTIONS.enabledColors!

  const buildings: DetectedBuilding[] = []

  for (let i = 0; i < maxPrompts; i++) {
    const c = candidates[i]
    // Skip if already covered by an accepted building (huge speedup + prevents duplicate counts!)
    if (coveredTarget[c.ty * targetW + c.tx] === 1) continue

    if (i % 10 === 0) {
      onStatus?.(`MobileSAM Auto (${yearLabel}): analisando região ${i + 1}/${maxPrompts}...`)
    }

    const origX = c.tx / targetScale
    const origY = c.ty / targetScale
    const samX = origX * entry.scale
    const samY = origY * entry.scale

    const pointCoords = new ort.Tensor('float32', new Float32Array([samX, samY, 0, 0]), [1, 2, 2])
    const results = await decoderSession.run({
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
    const mh = dims[dims.length - 2] || entry.origH
    const mw = dims[dims.length - 1] || entry.origW
    const maskData = maskTensor.data as Float32Array
    const iouScore = iouTensor?.data?.[0] ? Number(iouTensor.data[0]) : 0.8

    if (iouScore < minConf) continue

    const comp = extractConnectedMaskAtClick(maskData, mw, mh, origX, origY)
    if (!comp || comp.xs.length < 25) continue

    const sx = targetW / mw
    const sy = targetH / mh
    const areaTarget = comp.xs.length * sx * sy
    const roi = activeRois[c.roiIdx]
    const maxAllowedArea = Math.min(maxAreaOpt, roi.area * 0.42, targetW * targetH * 0.32)

    if (areaTarget < minAreaTarget || areaTarget > maxAllowedArea) continue

    // Check overlap with already accepted buildings + interior RGB / vegetation stats
    let overlapCount = 0
    let vegCount = 0
    let rSum = 0
    let gSum = 0
    let bSum = 0
    let sampleCount = 0
    let txSum = 0
    let tySum = 0

    const sampleStride = comp.xs.length > 2500 ? Math.ceil(comp.xs.length / 1500) : 1
    for (let k = 0; k < comp.xs.length; k += sampleStride) {
      const tx = Math.max(0, Math.min(targetW - 1, Math.round(comp.xs[k] * sx)))
      const ty = Math.max(0, Math.min(targetH - 1, Math.round(comp.ys[k] * sy)))
      if (coveredTarget[ty * targetW + tx] === 1) overlapCount++
      const p4 = (ty * targetW + tx) * 4
      const r = rgba[p4]
      const g = rgba[p4 + 1]
      const b = rgba[p4 + 2]
      if (isVegetationRgb(r, g, b)) vegCount++
      rSum += r
      gSum += g
      bSum += b
      txSum += tx
      tySum += ty
      sampleCount++
    }
    if (sampleCount === 0) continue

    // Reject duplicate / heavily overlapping masks
    if (overlapCount / sampleCount > 0.32) continue

    // Reject trees, bushes, grass, and sunlit weeds
    if (vegCount / sampleCount > 0.34) continue

    const centTx = txSum / sampleCount
    const centTy = tySum / sampleCount

    // Verify centroid is inside active polygon mask
    let matchedPoly: DrawnPolygonRegion | undefined
    if (hasPolyMask) {
      matchedPoly = polygons.find((p) => pointInHull(centTx, centTy, p.hull))
      if (!matchedPoly) continue
    }

    const avgR = rSum / sampleCount
    const avgG = gSum / sampleCount
    const avgB = bSum / sampleCount
    const roofType = classifyRoofColor(avgR, avgG, avgB)
    if (!enabledColors[roofType]) continue

    // Orthogonalize into crisp 90° rectangle or L-shape!
    const { polygon: orthoMaskPoly, rectangularity } = orthogonalizeBuildingMask(
      comp.xs,
      comp.ys,
      comp.minX,
      comp.minY,
      comp.maxX,
      comp.maxY
    )

    // Reject amorphous ground/yard blobs that are neither rectangular nor architectural L-shape
    if (rectangularity < minRect) continue

    const polyTarget = orthoMaskPoly.map((p) => ({
      x: Math.max(0, Math.min(targetW - 1, p.x * sx)),
      y: Math.max(0, Math.min(targetH - 1, p.y * sy)),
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

    // Reject extreme thin linear strips (roads/fences/walls with aspect ratio > 7.5)
    const aspect = Math.max(bw / bh, bh / bw)
    if (aspect > 7.5) continue

    // Mark pixels as covered so subsequent prompt points never duplicate this roof
    for (let k = 0; k < comp.xs.length; k++) {
      const tx = Math.max(0, Math.min(targetW - 1, Math.round(comp.xs[k] * sx)))
      const ty = Math.max(0, Math.min(targetH - 1, Math.round(comp.ys[k] * sy)))
      coveredTarget[ty * targetW + tx] = 1
    }

    const relCx = matchedPoly
      ? (centTx - matchedPoly.bbox[0]) / Math.max(1, matchedPoly.bbox[2] - matchedPoly.bbox[0])
      : undefined
    const relCy = matchedPoly
      ? (centTy - matchedPoly.bbox[1]) / Math.max(1, matchedPoly.bbox[3] - matchedPoly.bbox[1])
      : undefined

    const finalConf = Math.min(0.99, Math.max(0.5, iouScore * 0.78 + rectangularity * 0.22))

    buildings.push({
      cx: centTx / targetW,
      cy: centTy / targetH,
      relCx,
      relCy,
      x: bMinX,
      y: bMinY,
      w: bw,
      h: bh,
      area: Math.round(areaTarget),
      rectangularity,
      roofType,
      confidence: Number(finalConf.toFixed(3)),
      polygonIndex: matchedPoly?.index,
      polygon: polyTarget,
    })
  }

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
