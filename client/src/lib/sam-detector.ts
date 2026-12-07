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

const TRANSFORMERS_CDN =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js'
const SAM_MODEL_ID = 'Xenova/slimsam-77-uniform'

interface SamRuntime {
  model: any
  processor: any
  RawImage: any
  Tensor: any
  device: string
}

interface CachedEmbedding {
  key: string
  width: number
  height: number
  imageInputs: any
  embeddings: any
  rgba: Uint8ClampedArray
}

let samRuntimePromise: Promise<SamRuntime> | null = null
const embeddingCache: CachedEmbedding[] = []

function makeCacheKey(dataUrl: string): string {
  return `${dataUrl.length}::${dataUrl.slice(0, 48)}::${dataUrl.slice(-48)}`
}

/**
 * Dynamically loads Transformers.js v3 + SlimSAM (Xenova/slimsam-77-uniform) directly in the browser
 * (100% client-side on GitHub Pages, cached locally after first ~40MB download, zero backend required).
 */
export async function ensureSamLoaded(onStatus?: (msg: string) => void): Promise<SamRuntime> {
  if (samRuntimePromise) return samRuntimePromise

  samRuntimePromise = (async () => {
    try {
      onStatus?.('Carregando motor IA SlimSAM no navegador...')
      const mod: any = await import(/* @vite-ignore */ TRANSFORMERS_CDN)
      const { SamModel, AutoProcessor, RawImage, Tensor, env } = mod
      env.allowLocalModels = false
      env.useBrowserCache = true

      const progressCallback = (p: any) => {
        if (p && typeof p.progress === 'number') {
          onStatus?.(`Baixando SlimSAM (cache único): ${Math.round(p.progress)}%`)
        }
      }

      const processor = await AutoProcessor.from_pretrained(SAM_MODEL_ID, {
        progress_callback: progressCallback,
      })

      let model: any = null
      let device = 'wasm'
      const hasWebGpu = typeof navigator !== 'undefined' && Boolean((navigator as any).gpu)
      if (hasWebGpu) {
        try {
          onStatus?.('Inicializando SlimSAM (WebGPU)...')
          model = await SamModel.from_pretrained(SAM_MODEL_ID, {
            device: 'webgpu',
            dtype: 'fp32',
            progress_callback: progressCallback,
          })
          device = 'webgpu'
        } catch {
          model = null
        }
      }

      if (!model) {
        onStatus?.('Inicializando SlimSAM (WASM/CPU)...')
        model = await SamModel.from_pretrained(SAM_MODEL_ID, {
          device: 'wasm',
          dtype: 'fp32',
          progress_callback: progressCallback,
        })
        device = 'wasm'
      }

      onStatus?.(`SlimSAM pronto (${device.toUpperCase()})!`)
      return { model, processor, RawImage, Tensor, device }
    } catch (err) {
      samRuntimePromise = null
      throw err
    }
  })()

  return samRuntimePromise
}

async function getOrComputeEmbedding(
  dataUrl: string,
  onStatus?: (msg: string) => void
): Promise<{ runtime: SamRuntime; entry: CachedEmbedding }> {
  const runtime = await ensureSamLoaded(onStatus)
  const key = makeCacheKey(dataUrl)
  const hit = embeddingCache.find((e) => e.key === key)
  if (hit) return { runtime, entry: hit }

  onStatus?.('Codificando imagem com SlimSAM (1x por imagem)...')
  const img = await loadImage(dataUrl)
  const targetW = Math.min(960, img.naturalWidth || img.width || 960)
  const scale = targetW / (img.naturalWidth || img.width || targetW)
  const targetH = Math.max(100, Math.round((img.naturalHeight || img.height || 600) * scale))

  const canvas = document.createElement('canvas')
  canvas.width = targetW
  canvas.height = targetH
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas indisponível para SlimSAM.')
  ctx.drawImage(img, 0, 0, targetW, targetH)
  const imgData = ctx.getImageData(0, 0, targetW, targetH)

  const rawImage = new runtime.RawImage(imgData.data, targetW, targetH, 4)
  const imageInputs = await runtime.processor(rawImage)
  const embeddings = await runtime.model.get_image_embeddings(imageInputs)

  const entry: CachedEmbedding = {
    key,
    width: targetW,
    height: targetH,
    imageInputs,
    embeddings,
    rgba: imgData.data,
  }

  embeddingCache.push(entry)
  if (embeddingCache.length > 6) embeddingCache.shift()
  return { runtime, entry }
}

function extractConnectedMaskComponent(
  maskData: Uint8Array | Int8Array | Float32Array,
  channelOffset: number,
  w: number,
  h: number,
  seedX: number,
  seedY: number
): { xs: number[]; ys: number[]; minX: number; minY: number; maxX: number; maxY: number } | null {
  const sx = Math.max(0, Math.min(w - 1, Math.round(seedX)))
  const sy = Math.max(0, Math.min(h - 1, Math.round(seedY)))

  // Find nearest positive mask pixel within small radius around seed
  let startX = -1
  let startY = -1
  for (let r = 0; r <= 6 && startX === -1; r++) {
    for (let dy = -r; dy <= r && startX === -1; dy++) {
      for (let dx = -r; dx <= r && startX === -1; dx++) {
        const nx = sx + dx
        const ny = sy + dy
        if (nx >= 0 && nx < w && ny >= 0 && ny < h && maskData[channelOffset + ny * w + nx] > 0) {
          startX = nx
          startY = ny
        }
      }
    }
  }
  if (startX === -1) return null

  const visited = new Uint8Array(w * h)
  const queue = new Int32Array(w * h)
  let head = 0
  let tail = 0
  const startIdx = startY * w + startX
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
    const y = Math.floor(idx / w)
    const x = idx - y * w
    xs.push(x)
    ys.push(y)
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y

    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < w ? idx + 1 : -1,
      y > 0 ? idx - w : -1,
      y + 1 < h ? idx + w : -1,
    ]
    for (const nIdx of neighbors) {
      if (nIdx >= 0 && !visited[nIdx] && maskData[channelOffset + nIdx] > 0) {
        visited[nIdx] = 1
        queue[tail++] = nIdx
      }
    }
  }

  return { xs, ys, minX, minY, maxX, maxY }
}

async function decodeSinglePointMask(
  runtime: SamRuntime,
  entry: CachedEmbedding,
  px: number,
  py: number,
  maxAreaPx: number,
  preferRoofScale = false
): Promise<{
  xs: number[]
  ys: number[]
  minX: number
  minY: number
  maxX: number
  maxY: number
  score: number
} | null> {
  const reshaped = entry.imageInputs.reshaped_input_sizes[0]
  const orig = entry.imageInputs.original_sizes[0]
  const scaleX = Number(reshaped[1]) / Number(orig[1])
  const scaleY = Number(reshaped[0]) / Number(orig[0])

  const input_points = new runtime.Tensor('float32', [px * scaleX, py * scaleY], [1, 1, 1, 2])
  const input_labels = new runtime.Tensor('int64', [BigInt(1)], [1, 1, 1])

  const outputs = await runtime.model({
    ...entry.embeddings,
    input_points,
    input_labels,
  })

  const masks = await runtime.processor.post_process_masks(
    outputs.pred_masks,
    entry.imageInputs.original_sizes,
    entry.imageInputs.reshaped_input_sizes
  )

  const maskTensor = masks[0]
  const dims: number[] = maskTensor.dims // [1, numMasks, H, W]
  const numMasks = dims[1] || 3
  const mh = dims[2] || entry.height
  const mw = dims[3] || entry.width
  const planeSize = mw * mh
  const maskData = maskTensor.data as Uint8Array
  const scores = Array.from(outputs.iou_scores.data as Float32Array)

  const candidatesForPoint: Array<{
    xs: number[]
    ys: number[]
    minX: number
    minY: number
    maxX: number
    maxY: number
    score: number
  }> = []

  for (let ch = 0; ch < numMasks; ch++) {
    const comp = extractConnectedMaskComponent(maskData, ch * planeSize, mw, mh, px, py)
    if (!comp) continue
    const area = comp.xs.length
    if (area < 18 || area > maxAreaPx) continue
    const sc = Number(scores[ch] ?? 0.75)
    if (preferRoofScale && sc < 0.42) continue
    candidatesForPoint.push({ ...comp, score: sc })
  }

  if (candidatesForPoint.length === 0) return null

  if (preferRoofScale) {
    // For overhead roofs: prefer individual building scale (35..1600 px²) over giant neighborhood blocks
    candidatesForPoint.sort((a, b) => {
      const aIdeal = a.xs.length >= 35 && a.xs.length <= 1600 ? 0.15 : 0
      const bIdeal = b.xs.length >= 35 && b.xs.length <= 1600 ? 0.15 : 0
      return b.score + bIdeal - (a.score + aIdeal)
    })
  } else {
    candidatesForPoint.sort((a, b) => b.score - a.score)
  }

  const best = candidatesForPoint[0]

  return best
}

/**
 * Interactive "Varinha Mágica SAM": click 1 point on ANY building, galpão, deforestation patch, or rubble
 * inside ImageAnnotationEditor and get its exact segmented polygon contour in ~100ms!
 */
export async function segmentAtPointWithSam(
  dataUrl: string,
  clickX: number,
  clickY: number,
  canvasW: number,
  canvasH: number,
  onStatus?: (msg: string) => void
): Promise<{ polygon: Array<{ x: number; y: number }>; score: number; areaPx: number } | null> {
  const { runtime, entry } = await getOrComputeEmbedding(dataUrl, onStatus)
  const sx = (clickX / Math.max(1, canvasW)) * entry.width
  const sy = (clickY / Math.max(1, canvasH)) * entry.height
  const maxAllowedArea = Math.round(entry.width * entry.height * 0.42)

  onStatus?.('Segmentando objeto com SlimSAM...')
  const comp = await decodeSinglePointMask(runtime, entry, sx, sy, maxAllowedArea)
  if (!comp) return null

  const polyInEmb = extractComponentPolygon(comp.xs, comp.ys, comp.minX, comp.minY, comp.maxX, comp.maxY)
  const scaleBackX = canvasW / entry.width
  const scaleBackY = canvasH / entry.height

  return {
    polygon: polyInEmb.map((p) => ({ x: p.x * scaleBackX, y: p.y * scaleBackY })),
    score: comp.score,
    areaPx: comp.xs.length,
  }
}

function pointInHull(x: number, y: number, hull: Array<[number, number]>): boolean {
  let inside = false
  for (let i = 0, j = hull.length - 1; i < hull.length; j = i++) {
    const xi = hull[i][0], yi = hull[i][1]
    const xj = hull[j][0], yj = hull[j][1]
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * Automatic Building Segmentation using SlimSAM (Xenova/slimsam-77-uniform):
 * Encodes each image ONCE, probes a smart non-vegetation grid inside the active polygon(s),
 * segments large & small roofs accurately, deduplicates overlapping masks (NMS), and returns
 * the exact same ImageDetectionResult format used by the report & editor!
 */
export async function detectBuildingsWithSam(
  dataUrl: string,
  yearLabel: string,
  options: DetectionOptions = DEFAULT_DETECTION_OPTIONS,
  onStatus?: (msg: string) => void
): Promise<ImageDetectionResult> {
  const { runtime, entry } = await getOrComputeEmbedding(dataUrl, onStatus)
  const { width: targetW, height: targetH, rgba } = entry

  const polygons: DrawnPolygonRegion[] = extractDrawnPolygons(
    rgba,
    targetW,
    targetH,
    options.borderColor || 'none',
    options.referencePolygons
  )

  const minArea = Math.max(24, options.minAreaPx || 32)
  const enabledColors = options.enabledColors || { branco: true, cinza: true, laranja: true }

  // Build smart non-vegetation prompt points inside active polygons (or whole image)
  const promptPoints: Array<{ x: number; y: number; polyIdx?: number; maxArea: number }> = []

  const isLikelyNonVegPixel = (x: number, y: number): boolean => {
    const p = (Math.round(y) * targetW + Math.round(x)) * 4
    const r = rgba[p]
    const g = rgba[p + 1]
    const b = rgba[p + 2]
    const maxC = Math.max(r, g, b)
    if (maxC < 55) return false // dark shadow
    const exg = (2 * g - r - b) / 255
    if (exg > 0.06) return false // green vegetation
    // Skip bright yellow/cyan/red polygon border line itself
    if (r > 200 && g > 190 && b < 90) return false
    return true
  }

  if (polygons.length > 0) {
    for (const poly of polygons) {
      const [x0, y0, x1, y1] = poly.bbox
      const bw = Math.max(10, x1 - x0)
      const bh = Math.max(10, y1 - y0)
      const step = Math.max(12, Math.min(26, Math.round(Math.sqrt((bw * bh) / 36))))
      const polyMaxArea = Math.min(3800, Math.max(400, Math.round(poly.areaPx * 0.28)))

      for (let py = y0 + Math.round(step / 2); py < y1; py += step) {
        for (let px = x0 + Math.round(step / 2); px < x1; px += step) {
          if (!pointInHull(px, py, poly.hull)) continue
          if (!isLikelyNonVegPixel(px, py)) continue
          promptPoints.push({ x: px, y: py, polyIdx: poly.index, maxArea: polyMaxArea })
        }
      }
    }
  } else {
    const step = Math.max(36, Math.round(Math.sqrt((targetW * targetH) / 70)))
    const imgMaxArea = 3800
    for (let py = Math.round(targetH * 0.05); py < targetH * 0.94; py += step) {
      for (let px = Math.round(targetW * 0.04); px < targetW * 0.96; px += step) {
        if (!isLikelyNonVegPixel(px, py)) continue
        promptPoints.push({ x: px, y: py, maxArea: imgMaxArea })
      }
    }
  }

  // Cap total prompts to keep browser responsive while covering all areas
  const maxPrompts = 85
  const sampledPrompts =
    promptPoints.length > maxPrompts
      ? promptPoints.filter((_, idx) => idx % Math.ceil(promptPoints.length / maxPrompts) === 0)
      : promptPoints

  interface RawSamCandidate {
    xs: number[]
    ys: number[]
    minX: number
    minY: number
    maxX: number
    maxY: number
    area: number
    cx: number
    cy: number
    score: number
    polyIdx?: number
    roofType: 'branco' | 'cinza' | 'laranja'
  }

  const rawCandidates: RawSamCandidate[] = []

  for (let i = 0; i < sampledPrompts.length; i++) {
    const pt = sampledPrompts[i]
    if (i % 6 === 0) {
      onStatus?.(`SlimSAM (${yearLabel}): segmentando ${i + 1}/${sampledPrompts.length}...`)
    }

    // Skip if already covered inside a high-confidence candidate we found
    const alreadyCovered = rawCandidates.some(
      (c) => pt.x >= c.minX && pt.x <= c.maxX && pt.y >= c.minY && pt.y <= c.maxY && c.score >= 0.80
    )
    if (alreadyCovered) continue

    const comp = await decodeSinglePointMask(runtime, entry, pt.x, pt.y, pt.maxArea, true)
    if (!comp) continue

    const area = comp.xs.length
    if (area < minArea) continue

    // Check vegetation, shadow/asphalt, and internal luminance scatter strictly on the actual segmented pixels
    let greenPx = 0
    let darkPx = 0
    let sumR = 0
    let sumG = 0
    let sumB = 0
    let graySum = 0
    let graySqSum = 0
    for (let k = 0; k < area; k++) {
      const idx4 = (comp.ys[k] * targetW + comp.xs[k]) * 4
      const r = rgba[idx4]
      const g = rgba[idx4 + 1]
      const b = rgba[idx4 + 2]
      sumR += r
      sumG += g
      sumB += b
      const luma = 0.299 * r + 0.587 * g + 0.114 * b
      graySum += luma
      graySqSum += luma * luma
      if (luma < 68) darkPx++
      if ((2 * g - r - b) / 255 > 0.05) greenPx++
    }
    if (greenPx / area > 0.22) continue
    if (darkPx / area > 0.28) continue
    const grayMean = graySum / area
    const grayStd = Math.sqrt(Math.max(0, graySqSum / area - grayMean * grayMean))
    if (grayStd > 54) continue // rejects entire street blocks / mixed yards

    const avgR = sumR / area
    const avgG = sumG / area
    const avgB = sumB / area
    const roofType: 'branco' | 'cinza' | 'laranja' =
      avgR - avgG >= 14 && avgG - avgB >= 6
        ? 'laranja'
        : (avgR + avgG + avgB) / 3 >= 175
        ? 'branco'
        : 'cinza'
    if (!enabledColors[roofType]) continue

    const cx = comp.xs.reduce((a, b) => a + b, 0) / area
    const cy = comp.ys.reduce((a, b) => a + b, 0) / area

    // Strict polygon containment: >= 78% of segmented pixels MUST lie inside the active polygon (prevents spilling across borders!)
    let polyIdx = pt.polyIdx
    if (polygons.length > 0) {
      const hitPoly = polygons.find((p) => pointInHull(cx, cy, p.hull))
      if (!hitPoly) continue
      let insidePx = 0
      const stepCheck = Math.max(1, Math.floor(area / 120))
      let checkedPx = 0
      for (let k = 0; k < area; k += stepCheck) {
        if (pointInHull(comp.xs[k], comp.ys[k], hitPoly.hull)) insidePx++
        checkedPx++
      }
      if (checkedPx > 0 && insidePx / checkedPx < 0.78) continue
      polyIdx = hitPoly.index
    }

    if (comp.score < Math.max(0.45, options.minConfidence - 0.08)) continue

    rawCandidates.push({
      ...comp,
      area,
      cx,
      cy,
      polyIdx,
      roofType,
    })
  }

  // Non-Maximum Suppression (deduplicate overlapping SAM masks by bbox IoU & center containment)
  rawCandidates.sort((a, b) => b.score * Math.log(b.area + 1) - a.score * Math.log(a.area + 1))
  const kept: RawSamCandidate[] = []

  for (const cand of rawCandidates) {
    const isDup = kept.some((k) => {
      const ix0 = Math.max(cand.minX, k.minX)
      const iy0 = Math.max(cand.minY, k.minY)
      const ix1 = Math.min(cand.maxX, k.maxX)
      const iy1 = Math.min(cand.maxY, k.maxY)
      if (ix1 <= ix0 || iy1 <= iy0) return false
      const inter = (ix1 - ix0) * (iy1 - iy0)
      const a1 = (cand.maxX - cand.minX + 1) * (cand.maxY - cand.minY + 1)
      const a2 = (k.maxX - k.minX + 1) * (k.maxY - k.minY + 1)
      const iou = inter / Math.max(1, a1 + a2 - inter)
      const overlapMin = inter / Math.max(1, Math.min(a1, a2))
      return iou > 0.35 || overlapMin > 0.58
    })
    if (!isDup) kept.push(cand)
  }

  const buildings: DetectedBuilding[] = kept.map((c) => {
    const polyRef = polygons.find((p) => p.index === c.polyIdx)
    const relCx = polyRef
      ? (c.cx - polyRef.bbox[0]) / Math.max(1, polyRef.bbox[2] - polyRef.bbox[0])
      : undefined
    const relCy = polyRef
      ? (c.cy - polyRef.bbox[1]) / Math.max(1, polyRef.bbox[3] - polyRef.bbox[1])
      : undefined
    const polygon = extractComponentPolygon(c.xs, c.ys, c.minX, c.minY, c.maxX, c.maxY)

    return {
      cx: c.cx / targetW,
      cy: c.cy / targetH,
      relCx,
      relCy,
      x: c.minX,
      y: c.minY,
      w: c.maxX - c.minX + 1,
      h: c.maxY - c.minY + 1,
      area: c.area,
      rectangularity: c.area / Math.max(1, (c.maxX - c.minX + 1) * (c.maxY - c.minY + 1)),
      roofType: c.roofType,
      confidence: Math.min(0.99, c.score),
      polygonIndex: c.polyIdx,
      polygon,
    }
  })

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
    options.minConfidence,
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
