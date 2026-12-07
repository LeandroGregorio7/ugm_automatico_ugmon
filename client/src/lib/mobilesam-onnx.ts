import { extractComponentPolygon, loadImage } from '@/lib/building-detector'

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
  if (embeddingCache.length > 5) embeddingCache.shift()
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

/**
 * Interactive MobileSAM (1-Click Roof/Object Segmentation):
 * Encodes image ONCE (~2s in CPU WASM), then decodes each click in ~15ms using Meta's official SAM decoder!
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

  // Convert canvas click coordinates to 1024-scaled SAM prompt coordinates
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

  const dims: number[] = maskTensor.dims // [1, 1, origH, origW] or [1, N, origH, origW]
  const mh = dims[dims.length - 2] || entry.origH
  const mw = dims[dims.length - 1] || entry.origW
  const maskData = maskTensor.data as Float32Array
  const score = iouTensor?.data?.[0] ? Number(iouTensor.data[0]) : 0.85

  const comp = extractConnectedMaskAtClick(maskData, mw, mh, origClickX, origClickY)
  if (!comp || comp.xs.length < 15) return null

  // Reject giant whole-image background masks (> 45% of image)
  if (comp.xs.length > mw * mh * 0.45) return null

  const polyInMask = extractComponentPolygon(comp.xs, comp.ys, comp.minX, comp.minY, comp.maxX, comp.maxY)
  const sx = canvasW / mw
  const sy = canvasH / mh

  return {
    polygon: polyInMask.map((p) => ({ x: p.x * sx, y: p.y * sy })),
    score,
    areaPx: comp.xs.length,
  }
}
