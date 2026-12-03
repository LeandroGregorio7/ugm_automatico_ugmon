export type BorderMaskColor = 'none' | 'yellow' | 'red' | 'cyan'

export interface DetectedBuilding {
  cx: number // normalized 0..1
  cy: number // normalized 0..1
  x: number
  y: number
  w: number
  h: number
  area: number
  confidence: number
  polygonIndex?: number // 1-based when border mask mode is active
}

export interface DrawnPolygonRegion {
  index: number // 1-based
  hull: Array<[number, number]>
  bbox: [number, number, number, number] // minX, minY, maxX, maxY
  cx: number // normalized 0..1
  cy: number // normalized 0..1
  areaPx: number
}

export interface DetectionOptions {
  minConfidence: number // 0.45 .. 0.85 (default 0.58)
  minAreaPx: number     // default 22 (at 900px analysis width)
  maxAreaPx: number     // default 5500
  borderColor?: BorderMaskColor
}

export interface ImageDetectionResult {
  buildings: DetectedBuilding[]
  count: number
  annotatedDataUrl: string
  polygons: DrawnPolygonRegion[]
  perPolygonCounts: Array<{ index: number; count: number; cx: number; cy: number }>
}

export interface ThresholdPreviewPoint {
  threshold: number
  avgCount: number
  minCount: number
  maxCount: number
  stabilityScore: number
}

export interface AreaPreviewPoint {
  minAreaPx: number
  avgCount: number
  minCount: number
  maxCount: number
  stabilityScore: number
}

export interface ConfidenceProfileAnalysis {
  recommendedMin: number
  recommendedMax: number
  suggestedThreshold: number
  suggestedMinArea: number
  totalCandidates: number
  detectedPolygonCount: number
  distribution: ThresholdPreviewPoint[]
  areaDistribution: AreaPreviewPoint[]
  summary: string
}

export const DEFAULT_DETECTION_OPTIONS: DetectionOptions = {
  minConfidence: 0.58,
  minAreaPx: 22,
  maxAreaPx: 5500,
  borderColor: 'none',
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Não foi possível ler a imagem histórica.'))
    img.src = dataUrl
  })
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  const s = max === 0 ? 0 : d / max
  return [h, s, max]
}

function isBorderColorPixel(r: number, g: number, b: number, color: BorderMaskColor): boolean {
  if (color === 'yellow') {
    return r >= 150 && g >= 150 && r - b >= 40 && g - b >= 42 && Math.abs(r - g) <= 35
  }
  if (color === 'red') {
    return r >= 170 && g <= 95 && b <= 95 && r - g >= 85 && r - b >= 85
  }
  if (color === 'cyan') {
    return g >= 160 && b >= 165 && g - r >= 55 && b - r >= 60 && Math.abs(g - b) <= 40
  }
  return false
}

/**
 * Andrew's monotone chain 2D Convex Hull algorithm.
 */
function convexHull(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length <= 3) return points
  const sorted = [...points].sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]))
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

  const lower: Array<[number, number]> = []
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop()
    }
    lower.push(p)
  }
  const upper: Array<[number, number]> = []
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

function pointInPolygon(px: number, py: number, poly: Array<[number, number]>): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * Detects one or more colored polygons (e.g., yellow or red Google Earth Pro borders)
 * directly from the RGB screenshot, bridging 1px anti-aliased line gaps via cluster merging + Convex Hull.
 */
function extractDrawnPolygons(
  data: Uint8ClampedArray,
  targetW: number,
  targetH: number,
  borderColor: BorderMaskColor
): DrawnPolygonRegion[] {
  if (borderColor === 'none') return []
  const totalPx = targetW * targetH
  const border = new Uint8Array(totalPx)

  for (let i = 0; i < totalPx; i++) {
    const p = i * 4
    if (isBorderColorPixel(data[p], data[p + 1], data[p + 2], borderColor)) {
      border[i] = 1
    }
  }

  // Bridge small 2-3px gaps using 3x3 dilation (3 passes)
  let dil = new Uint8Array(border)
  for (let pass = 0; pass < 3; pass++) {
    const nxt = new Uint8Array(dil)
    for (let y = 1; y < targetH - 1; y++) {
      const row = y * targetW
      for (let x = 1; x < targetW - 1; x++) {
        if (!dil[row + x]) continue
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            nxt[row + dy * targetW + x + dx] = 1
          }
        }
      }
    }
    dil = nxt
  }

  const visited = new Uint8Array(totalPx)
  const queue = new Int32Array(totalPx)
  interface RawCluster {
    pts: Array<[number, number]>
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
  const clusters: RawCluster[] = []

  for (let start = 0; start < totalPx; start++) {
    if (!dil[start] || visited[start]) continue
    let head = 0
    let tail = 0
    queue[tail++] = start
    visited[start] = 1

    const pts: Array<[number, number]> = []
    let minX = targetW
    let minY = targetH
    let maxX = 0
    let maxY = 0

    while (head < tail) {
      const cur = queue[head++]
      const cy = Math.floor(cur / targetW)
      const cx = cur - cy * targetW
      if (border[cur]) pts.push([cx, cy])
      if (cx < minX) minX = cx
      if (cx > maxX) maxX = cx
      if (cy < minY) minY = cy
      if (cy > maxY) maxY = cy

      if (cx > 0 && dil[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1
        queue[tail++] = cur - 1
      }
      if (cx < targetW - 1 && dil[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1
        queue[tail++] = cur + 1
      }
      if (cy > 0 && dil[cur - targetW] && !visited[cur - targetW]) {
        visited[cur - targetW] = 1
        queue[tail++] = cur - targetW
      }
      if (cy < targetH - 1 && dil[cur + targetW] && !visited[cur + targetW]) {
        visited[cur + targetW] = 1
        queue[tail++] = cur + targetW
      }
    }

    const bw = maxX - minX
    const bh = maxY - minY
    if (bw >= 30 && bh >= 30 && pts.length >= 45) {
      clusters.push({ pts, minX, minY, maxX, maxY })
    }
  }

  // Merge overlapping or nearly-touching clusters (e.g., 1px line split across a bright roof)
  const pad = 16
  let merged = true
  while (merged) {
    merged = false
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const a = clusters[i]
        const b = clusters[j]
        const overlaps =
          a.minX - pad <= b.maxX &&
          a.maxX + pad >= b.minX &&
          a.minY - pad <= b.maxY &&
          a.maxY + pad >= b.minY
        if (overlaps) {
          a.pts = a.pts.concat(b.pts)
          a.minX = Math.min(a.minX, b.minX)
          a.minY = Math.min(a.minY, b.minY)
          a.maxX = Math.max(a.maxX, b.maxX)
          a.maxY = Math.max(a.maxY, b.maxY)
          clusters.splice(j, 1)
          merged = true
          break
        }
      }
      if (merged) break
    }
  }

  const regions: DrawnPolygonRegion[] = clusters
    .map((c) => {
      const hull = convexHull(c.pts)
      let area2 = 0
      for (let i = 0; i < hull.length; i++) {
        const [x1, y1] = hull[i]
        const [x2, y2] = hull[(i + 1) % hull.length]
        area2 += x1 * y2 - x2 * y1
      }
      const areaPx = Math.abs(area2) / 2
      const cx = (c.minX + c.maxX) / 2 / targetW
      const cy = (c.minY + c.maxY) / 2 / targetH
      return {
        index: 0,
        hull,
        bbox: [c.minX, c.minY, c.maxX, c.maxY] as [number, number, number, number],
        cx,
        cy,
        areaPx,
      }
    })
    .filter((r) => r.areaPx >= 1000)
    .sort((a, b) => a.cx + a.cy * 0.25 - (b.cx + b.cy * 0.25))

  regions.forEach((r, idx) => {
    r.index = idx + 1
  })
  return regions
}

function computeChannelStretch(data: Uint8ClampedArray, totalPx: number) {
  const histR = new Uint32Array(256)
  const histG = new Uint32Array(256)
  const histB = new Uint32Array(256)
  let validCount = 0

  for (let i = 0; i < totalPx; i++) {
    const p = i * 4
    const r = data[p]
    const g = data[p + 1]
    const b = data[p + 2]
    if (r < 12 && g < 12 && b < 12) continue
    histR[r]++
    histG[g]++
    histB[b]++
    validCount++
  }

  const findBounds = (hist: Uint32Array): [number, number] => {
    if (validCount === 0) return [0, 255]
    const loTarget = validCount * 0.02
    const hiTarget = validCount * 0.98
    let acc = 0
    let lo = 0
    let hi = 255
    for (let v = 0; v < 256; v++) {
      acc += hist[v]
      if (acc >= loTarget) {
        lo = v
        break
      }
    }
    acc = 0
    for (let v = 0; v < 256; v++) {
      acc += hist[v]
      if (acc >= hiTarget) {
        hi = v
        break
      }
    }
    return [lo, Math.max(lo + 20, hi)]
  }

  return {
    r: findBounds(histR),
    g: findBounds(histG),
    b: findBounds(histB),
  }
}

async function extractBuildingCandidates(
  dataUrl: string,
  minAreaPx: number,
  maxAreaPx: number,
  borderColor: BorderMaskColor = 'none'
): Promise<{
  img: HTMLImageElement
  targetW: number
  targetH: number
  polygons: DrawnPolygonRegion[]
  candidates: DetectedBuilding[]
}> {
  const img = await loadImage(dataUrl)
  const targetW = Math.min(900, img.naturalWidth || img.width || 900)
  const scale = targetW / (img.naturalWidth || img.width || targetW)
  const targetH = Math.max(100, Math.round((img.naturalHeight || img.height || 600) * scale))

  const workCanvas = document.createElement('canvas')
  workCanvas.width = targetW
  workCanvas.height = targetH
  const ctx = workCanvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Contexto Canvas indisponível.')

  ctx.drawImage(img, 0, 0, targetW, targetH)
  const imgData = ctx.getImageData(0, 0, targetW, targetH)
  const data = imgData.data
  const totalPx = targetW * targetH

  const polygons = extractDrawnPolygons(data, targetW, targetH, borderColor)

  const stretch = computeChannelStretch(data, totalPx)
  const norm = (val: number, [lo, hi]: [number, number]) =>
    Math.max(0, Math.min(255, ((val - lo) / (hi - lo)) * 255))

  const gray = new Float32Array(totalPx)
  const roofScore = new Float32Array(totalPx)

  for (let i = 0; i < totalPx; i++) {
    const p = i * 4
    const r0 = data[p]
    const g0 = data[p + 1]
    const b0 = data[p + 2]

    if (r0 < 14 && g0 < 14 && b0 < 14) continue
    // Exclude drawn border / pushpin pixels so pins aren't counted as buildings
    if (borderColor !== 'none' && isBorderColorPixel(r0, g0, b0, borderColor)) continue

    const y = Math.floor(i / targetW)
    if (y < targetH * 0.03 || y > targetH * 0.94) continue

    const r = norm(r0, stretch.r)
    const g = norm(g0, stretch.g)
    const b = norm(b0, stretch.b)
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b

    const [h, s, v] = rgbToHsv(r, g, b)
    const exg = (2 * g - r - b) / 255

    if (exg > 0.07 || (h >= 58 && h <= 168 && s > 0.20)) continue
    if (v < 0.26) continue

    let score = 0
    if (v > 0.62 && s < 0.25) {
      score = 0.72 + (v - 0.62) * 0.65
    } else if (v >= 0.42 && v <= 0.74 && s < 0.20) {
      score = 0.56 + (0.20 - s) * 1.05
    } else if ((h <= 36 || h >= 342) && s >= 0.20 && s <= 0.70 && v >= 0.36 && v <= 0.88) {
      score = 0.62 + ((r - g) / 255) * 0.42
    } else if (h >= 185 && h <= 235 && s >= 0.30 && v >= 0.42) {
      score = 0.58
    }

    roofScore[i] = Math.min(1, score)
  }

  const edge = new Float32Array(totalPx)
  for (let y = 1; y < targetH - 1; y++) {
    const row = y * targetW
    for (let x = 1; x < targetW - 1; x++) {
      const idx = row + x
      const gx =
        -gray[idx - targetW - 1] + gray[idx - targetW + 1] -
        2 * gray[idx - 1] + 2 * gray[idx + 1] -
        gray[idx + targetW - 1] + gray[idx + targetW + 1]
      const gy =
        -gray[idx - targetW - 1] - 2 * gray[idx - targetW] - gray[idx - targetW + 1] +
        gray[idx + targetW - 1] + 2 * gray[idx + targetW] + gray[idx + targetW + 1]
      edge[idx] = Math.min(1, Math.hypot(gx, gy) / 400)
    }
  }

  const mask = new Uint8Array(totalPx)
  for (let i = 0; i < totalPx; i++) {
    if (roofScore[i] >= 0.50) mask[i] = 1
  }

  const eroded = new Uint8Array(totalPx)
  for (let y = 1; y < targetH - 1; y++) {
    const row = y * targetW
    for (let x = 1; x < targetW - 1; x++) {
      const idx = row + x
      if (!mask[idx]) continue
      let neighbors = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          neighbors += mask[idx + dy * targetW + dx]
        }
      }
      if (neighbors >= 5) eroded[idx] = 1
    }
  }

  const cleanMask = new Uint8Array(totalPx)
  for (let y = 1; y < targetH - 1; y++) {
    const row = y * targetW
    for (let x = 1; x < targetW - 1; x++) {
      const idx = row + x
      if (!eroded[idx]) continue
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          cleanMask[idx + dy * targetW + dx] = 1
        }
      }
    }
  }

  const visited = new Uint8Array(totalPx)
  const queue = new Int32Array(totalPx)
  const candidates: DetectedBuilding[] = []

  for (let start = 0; start < totalPx; start++) {
    if (!cleanMask[start] || visited[start]) continue

    let head = 0
    let tail = 0
    queue[tail++] = start
    visited[start] = 1

    let minX = targetW
    let minY = targetH
    let maxX = 0
    let maxY = 0
    let area = 0
    let scoreSum = 0
    let edgeSum = 0
    let sumX = 0
    let sumY = 0

    while (head < tail) {
      const cur = queue[head++]
      const cy = Math.floor(cur / targetW)
      const cx = cur - cy * targetW

      area++
      sumX += cx
      sumY += cy
      scoreSum += roofScore[cur]
      edgeSum += edge[cur]

      if (cx < minX) minX = cx
      if (cx > maxX) maxX = cx
      if (cy < minY) minY = cy
      if (cy > maxY) maxY = cy

      if (cx > 0 && cleanMask[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1
        queue[tail++] = cur - 1
      }
      if (cx < targetW - 1 && cleanMask[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1
        queue[tail++] = cur + 1
      }
      if (cy > 0 && cleanMask[cur - targetW] && !visited[cur - targetW]) {
        visited[cur - targetW] = 1
        queue[tail++] = cur - targetW
      }
      if (cy < targetH - 1 && cleanMask[cur + targetW] && !visited[cur + targetW]) {
        visited[cur + targetW] = 1
        queue[tail++] = cur + targetW
      }
    }

    if (area < minAreaPx || area > maxAreaPx) continue

    const bw = maxX - minX + 1
    const bh = maxY - minY + 1
    const bboxArea = bw * bh
    const fillRatio = area / bboxArea
    const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh))
    if (aspect > 4.2 || fillRatio < 0.28) continue

    const centerX = sumX / area
    const centerY = sumY / area

    // If colored polygon masks were found, strictly keep ONLY buildings inside one of the drawn polygons!
    let polyIdx: number | undefined
    if (polygons.length > 0) {
      const hitPoly = polygons.find((poly) => pointInPolygon(centerX, centerY, poly.hull))
      if (!hitPoly) continue
      polyIdx = hitPoly.index
    }

    const avgSpectral = scoreSum / area
    const avgEdge = edgeSum / area
    const rectBonus = Math.min(1, fillRatio / 0.72)
    const edgeBonus = Math.min(1, avgEdge * 2.5)
    const confidence = Math.min(
      0.98,
      Math.max(0.38, 0.48 * avgSpectral + 0.28 * rectBonus + 0.24 * edgeBonus)
    )

    candidates.push({
      cx: centerX / targetW,
      cy: centerY / targetH,
      x: minX,
      y: minY,
      w: bw,
      h: bh,
      area,
      confidence,
      polygonIndex: polyIdx,
    })
  }

  return { img, targetW, targetH, polygons, candidates }
}

export async function analyzeConfidenceProfile(
  images: Array<{ year: string; dataUrl: string }>,
  currentMinAreaPx = DEFAULT_DETECTION_OPTIONS.minAreaPx,
  maxAreaPx = DEFAULT_DETECTION_OPTIONS.maxAreaPx,
  borderColor: BorderMaskColor = 'none'
): Promise<ConfidenceProfileAnalysis> {
  const perImageAll: DetectedBuilding[][] = []
  let maxPolys = 0

  for (const item of images) {
    const { candidates, polygons } = await extractBuildingCandidates(
      item.dataUrl,
      10,
      maxAreaPx,
      borderColor
    )
    perImageAll.push(candidates)
    if (polygons.length > maxPolys) maxPolys = polygons.length
  }

  const perImageAtArea = perImageAll.map((list) => list.filter((b) => b.area >= currentMinAreaPx))
  const allScores = perImageAtArea.flat().map((b) => b.confidence)

  const calcStats = (counts: number[]) => {
    const avg = counts.reduce((a, b) => a + b, 0) / Math.max(1, counts.length)
    const minC = Math.min(...counts)
    const maxC = Math.max(...counts)
    const variance =
      counts.reduce((acc, c) => acc + Math.pow(c - avg, 2), 0) / Math.max(1, counts.length)
    const cv = avg > 0 ? Math.sqrt(variance) / avg : 1.5
    const stabilityScore = Math.max(0, Math.min(100, Math.round((1 - Math.min(1, cv)) * 100)))
    return { avgCount: Math.round(avg), minCount: minC, maxCount: maxC, stabilityScore }
  }

  const thresholds = [0.46, 0.50, 0.54, 0.58, 0.62, 0.66, 0.70, 0.74]
  const distribution: ThresholdPreviewPoint[] = thresholds.map((th) => ({
    threshold: th,
    ...calcStats(perImageAtArea.map((list) => list.filter((b) => b.confidence >= th).length)),
  }))

  const viable = distribution.filter((d) => d.avgCount >= 1)
  let best = viable[0] || distribution[2]
  let bestRank = -Infinity
  for (const pt of viable) {
    const countPenalty = pt.avgCount > 220 ? -25 : 10
    const midRangeBonus = pt.threshold >= 0.54 && pt.threshold <= 0.66 ? 15 : 0
    const rank = pt.stabilityScore + countPenalty + midRangeBonus
    if (rank > bestRank) {
      bestRank = rank
      best = pt
    }
  }

  const areaSteps = [12, 18, 24, 32, 44, 60]
  const areaDistribution: AreaPreviewPoint[] = areaSteps.map((minArea) => ({
    minAreaPx: minArea,
    ...calcStats(
      perImageAll.map(
        (list) => list.filter((b) => b.area >= minArea && b.confidence >= best.threshold).length
      )
    ),
  }))

  const viableArea = areaDistribution.filter((a) => a.avgCount >= 1)
  let bestArea = viableArea[0] || areaDistribution[1]
  let bestAreaRank = -Infinity
  for (const pt of viableArea) {
    const midBonus = pt.minAreaPx >= 18 && pt.minAreaPx <= 32 ? 12 : 0
    const rank = pt.stabilityScore + midBonus
    if (rank > bestAreaRank) {
      bestAreaRank = rank
      bestArea = pt
    }
  }

  const sortedScores = [...allScores].sort((a, b) => a - b)
  const p45 = sortedScores[Math.floor(sortedScores.length * 0.45)] ?? 0.54
  const p80 = sortedScores[Math.floor(sortedScores.length * 0.80)] ?? 0.66
  const recMin = Number(Math.max(0.46, Math.min(best.threshold - 0.04, p45)).toFixed(2))
  const recMax = Number(Math.min(0.76, Math.max(best.threshold + 0.04, p80)).toFixed(2))

  const maskNote =
    borderColor !== 'none'
      ? maxPolys > 0
        ? `Máscara ativa (${maxPolys} polígono(s) isolado(s)). `
        : `Nenhuma borda fechada encontrada na cor selecionada (usando imagem inteira). `
      : ''

  const summary =
    allScores.length === 0
      ? `${maskNote}Nenhum candidato encontrado. Tente diminuir o Tamanho Mínimo ou mudar a cor da borda.`
      : `${maskNote}Faixa ideal: confiança ${recMin.toFixed(2)}–${recMax.toFixed(2)} (sugerido ${best.threshold.toFixed(2)}) e tamanho mínimo ${bestArea.minAreaPx} px² (~${best.avgCount} edificações/ano).`

  return {
    recommendedMin: recMin,
    recommendedMax: recMax,
    suggestedThreshold: best.threshold,
    suggestedMinArea: bestArea.minAreaPx,
    totalCandidates: allScores.length,
    detectedPolygonCount: maxPolys,
    distribution,
    areaDistribution,
    summary,
  }
}

export async function renderAnnotatedDetectionImage(
  dataUrl: string,
  yearLabel: string,
  buildings: DetectedBuilding[],
  minConfidence: number,
  delta?: { added: number; removed: number },
  polygons: DrawnPolygonRegion[] = []
): Promise<string> {
  const img = await loadImage(dataUrl)
  const targetW = Math.min(900, img.naturalWidth || img.width || 900)
  const scale = targetW / (img.naturalWidth || img.width || targetW)
  const targetH = Math.max(100, Math.round((img.naturalHeight || img.height || 600) * scale))

  const outCanvas = document.createElement('canvas')
  outCanvas.width = targetW
  outCanvas.height = targetH
  const ctx = outCanvas.getContext('2d')
  if (!ctx) return dataUrl

  ctx.drawImage(img, 0, 0, targetW, targetH)

  // Draw detected polygon masks + per-polygon count badges
  for (const poly of polygons) {
    if (poly.hull.length < 3) continue
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(poly.hull[0][0], poly.hull[0][1])
    for (let i = 1; i < poly.hull.length; i++) ctx.lineTo(poly.hull[i][0], poly.hull[i][1])
    ctx.closePath()
    ctx.fillStyle = 'rgba(34, 211, 238, 0.12)'
    ctx.fill()
    ctx.lineWidth = 2.4
    ctx.strokeStyle = '#22D3EE'
    ctx.stroke()

    const countInPoly = buildings.filter((b) => b.polygonIndex === poly.index).length
    const [bx, by] = [poly.bbox[0], Math.max(34, poly.bbox[1] - 4)]
    const badge = `Área ${poly.index}: ${countInPoly}`
    ctx.font = 'bold 12px Arial, sans-serif'
    const tw = ctx.measureText(badge).width + 12
    ctx.fillStyle = 'rgba(15, 61, 94, 0.92)'
    ctx.fillRect(bx, by - 18, tw, 20)
    ctx.fillStyle = '#FACC15'
    ctx.fillText(badge, bx + 6, by - 4)
    ctx.restore()
  }

  ctx.lineWidth = 1.6
  ctx.font = 'bold 10px Arial, sans-serif'

  for (const b of buildings) {
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)'
    ctx.strokeRect(b.x + 1, b.y + 1, Math.max(2, b.w - 2), Math.max(2, b.h - 2))
    ctx.strokeStyle = '#EF4444'
    ctx.strokeRect(b.x, b.y, b.w, b.h)

    const label = b.confidence.toFixed(2)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.68)'
    ctx.fillRect(b.x, Math.max(30, b.y - 11), 24, 11)
    ctx.fillStyle = '#FACC15'
    ctx.fillText(label, b.x + 2, Math.max(39, b.y - 2))
  }

  ctx.fillStyle = 'rgba(0, 0, 0, 0.82)'
  ctx.fillRect(0, 0, targetW, 30)
  ctx.fillStyle = '#FFFFFF'
  ctx.font = 'bold 13px Arial, sans-serif'
  ctx.textAlign = 'left'
  const polyTag = polygons.length > 0 ? ` • ${polygons.length} Polígono(s)` : ''
  ctx.fillText(`Ano ${yearLabel} (Limiar ≥ ${minConfidence.toFixed(2)}${polyTag})`, 10, 20)

  ctx.textAlign = 'right'
  ctx.fillStyle = '#FACC15'
  if (delta) {
    ctx.fillText(
      `Total: ${buildings.length}   |   +${delta.added} Novas   |   -${delta.removed} Removidas`,
      targetW - 10,
      20
    )
  } else {
    ctx.fillText(`Detectadas: ${buildings.length}`, targetW - 10, 20)
  }

  return outCanvas.toDataURL('image/jpeg', 0.90)
}

export async function detectBuildingsInImage(
  dataUrl: string,
  yearLabel: string,
  options: DetectionOptions = DEFAULT_DETECTION_OPTIONS
): Promise<ImageDetectionResult> {
  const { polygons, candidates } = await extractBuildingCandidates(
    dataUrl,
    options.minAreaPx,
    options.maxAreaPx,
    options.borderColor || 'none'
  )
  const filtered = candidates.filter((b) => b.confidence >= options.minConfidence)
  const perPolygonCounts = polygons.map((poly) => ({
    index: poly.index,
    count: filtered.filter((b) => b.polygonIndex === poly.index).length,
    cx: poly.cx,
    cy: poly.cy,
  }))
  const annotatedDataUrl = await renderAnnotatedDetectionImage(
    dataUrl,
    yearLabel,
    filtered,
    options.minConfidence,
    undefined,
    polygons
  )
  return {
    buildings: filtered,
    count: filtered.length,
    annotatedDataUrl,
    polygons,
    perPolygonCounts,
  }
}

export interface TemporalCountRow {
  year: number
  added: number
  removed: number
  total: number
}

export function computeTemporalChanges(
  yearlyDetections: Array<{ year: number; buildings: DetectedBuilding[] }>,
  matchRadiusNormalized = 0.022
): TemporalCountRow[] {
  const sorted = [...yearlyDetections].sort((a, b) => a.year - b.year)
  const rows: TemporalCountRow[] = []

  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i]
    if (i === 0) {
      rows.push({
        year: curr.year,
        added: 0,
        removed: 0,
        total: curr.buildings.length,
      })
      continue
    }

    const prev = sorted[i - 1]
    const matchedPrev = new Set<number>()
    let matchedCurrCount = 0

    for (const bCurr of curr.buildings) {
      let bestIdx = -1
      let bestDist = matchRadiusNormalized
      for (let j = 0; j < prev.buildings.length; j++) {
        if (matchedPrev.has(j)) continue
        const bPrev = prev.buildings[j]
        const dist = Math.hypot(bCurr.cx - bPrev.cx, bCurr.cy - bPrev.cy)
        if (dist <= bestDist) {
          bestDist = dist
          bestIdx = j
        }
      }
      if (bestIdx !== -1) {
        matchedPrev.add(bestIdx)
        matchedCurrCount++
      }
    }

    const added = Math.max(0, curr.buildings.length - matchedCurrCount)
    const removed = Math.max(0, prev.buildings.length - matchedPrev.size)

    rows.push({
      year: curr.year,
      added,
      removed,
      total: curr.buildings.length,
    })
  }

  return rows
}
