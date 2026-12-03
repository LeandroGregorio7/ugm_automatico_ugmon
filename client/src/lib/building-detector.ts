export interface DetectedBuilding {
  cx: number // normalized 0..1
  cy: number // normalized 0..1
  x: number
  y: number
  w: number
  h: number
  area: number
  confidence: number
}

export interface DetectionOptions {
  minConfidence: number // 0.45 .. 0.85 (default 0.58)
  minAreaPx: number     // default 22 (at 900px analysis width)
  maxAreaPx: number     // default 5500
}

export interface ImageDetectionResult {
  buildings: DetectedBuilding[]
  count: number
  annotatedDataUrl: string
}

export interface ThresholdPreviewPoint {
  threshold: number
  avgCount: number
  minCount: number
  maxCount: number
  stabilityScore: number // 0..100 (higher = more consistent across years)
}

export interface ConfidenceProfileAnalysis {
  recommendedMin: number
  recommendedMax: number
  suggestedThreshold: number
  totalCandidates: number
  distribution: ThresholdPreviewPoint[]
  summary: string
}

export const DEFAULT_DETECTION_OPTIONS: DetectionOptions = {
  minConfidence: 0.58,
  minAreaPx: 22,
  maxAreaPx: 5500,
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

/**
 * Computes 2%-98% per-channel percentile bounds to remove atmospheric haze / blue tint
 * differences between Google Earth Pro historical dates (e.g., hazy 2024 vs crisp 2018).
 */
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

/**
 * Extracts all candidate building blobs above a low floor (0.38) with radiometric normalization.
 */
async function extractBuildingCandidates(
  dataUrl: string,
  minAreaPx: number,
  maxAreaPx: number
): Promise<{
  img: HTMLImageElement
  targetW: number
  targetH: number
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

    const avgSpectral = scoreSum / area
    const avgEdge = edgeSum / area
    const rectBonus = Math.min(1, fillRatio / 0.72)
    const edgeBonus = Math.min(1, avgEdge * 2.5)
    const confidence = Math.min(
      0.98,
      Math.max(0.38, 0.48 * avgSpectral + 0.28 * rectBonus + 0.24 * edgeBonus)
    )

    candidates.push({
      cx: sumX / area / targetW,
      cy: sumY / area / targetH,
      x: minX,
      y: minY,
      w: bw,
      h: bh,
      area,
      confidence,
    })
  }

  return { img, targetW, targetH, candidates }
}

/**
 * Pre-analyzes all uploaded images to compute the real confidence distribution and recommend
 * the optimal confidence interval + threshold (balancing precision and cross-year stability).
 */
export async function analyzeConfidenceProfile(
  images: Array<{ year: string; dataUrl: string }>,
  minAreaPx = DEFAULT_DETECTION_OPTIONS.minAreaPx,
  maxAreaPx = DEFAULT_DETECTION_OPTIONS.maxAreaPx
): Promise<ConfidenceProfileAnalysis> {
  const perImageCandidates: DetectedBuilding[][] = []
  const allScores: number[] = []

  for (const item of images) {
    const { candidates } = await extractBuildingCandidates(item.dataUrl, minAreaPx, maxAreaPx)
    perImageCandidates.push(candidates)
    candidates.forEach((c) => allScores.push(c.confidence))
  }

  const thresholds = [0.46, 0.50, 0.54, 0.58, 0.62, 0.66, 0.70, 0.74]
  const distribution: ThresholdPreviewPoint[] = thresholds.map((th) => {
    const counts = perImageCandidates.map(
      (list) => list.filter((b) => b.confidence >= th).length
    )
    const avg = counts.reduce((a, b) => a + b, 0) / Math.max(1, counts.length)
    const minC = Math.min(...counts)
    const maxC = Math.max(...counts)
    const variance =
      counts.reduce((acc, c) => acc + Math.pow(c - avg, 2), 0) / Math.max(1, counts.length)
    const cv = avg > 0 ? Math.sqrt(variance) / avg : 1.5
    const stabilityScore = Math.max(0, Math.min(100, Math.round((1 - Math.min(1, cv)) * 100)))
    return {
      threshold: th,
      avgCount: Math.round(avg),
      minCount: minC,
      maxCount: maxC,
      stabilityScore,
    }
  })

  // Choose optimal threshold: non-zero average count (preferring 10..250) with highest stability and knee balance
  const viable = distribution.filter((d) => d.avgCount >= 4)
  let best = viable[0] || distribution[2]
  let bestRank = -Infinity

  for (const pt of viable) {
    const countPenalty = pt.avgCount > 220 ? -25 : pt.avgCount < 8 ? -20 : 12
    const midRangeBonus = pt.threshold >= 0.54 && pt.threshold <= 0.66 ? 15 : 0
    const rank = pt.stabilityScore + countPenalty + midRangeBonus
    if (rank > bestRank) {
      bestRank = rank
      best = pt
    }
  }

  // Compute recommended interval around the best threshold (45th to 80th percentile of scores)
  const sortedScores = [...allScores].sort((a, b) => a - b)
  const p45 = sortedScores[Math.floor(sortedScores.length * 0.45)] ?? 0.54
  const p80 = sortedScores[Math.floor(sortedScores.length * 0.80)] ?? 0.66
  const recMin = Number(Math.max(0.46, Math.min(best.threshold - 0.04, p45)).toFixed(2))
  const recMax = Number(Math.min(0.76, Math.max(best.threshold + 0.04, p80)).toFixed(2))

  const summary =
    allScores.length === 0
      ? 'Nenhum candidato encontrado. Tente diminuir o Tamanho Mínimo.'
      : `Faixa ideal para estas ${images.length} imagem(ns): ${recMin.toFixed(2)} a ${recMax.toFixed(2)} (sugerido: ${best.threshold.toFixed(2)}, média de ~${best.avgCount} edificações/ano com ${best.stabilityScore}% de estabilidade interanual).`

  return {
    recommendedMin: recMin,
    recommendedMax: recMax,
    suggestedThreshold: best.threshold,
    totalCandidates: allScores.length,
    distribution,
    summary,
  }
}

export async function detectBuildingsInImage(
  dataUrl: string,
  yearLabel: string,
  options: DetectionOptions = DEFAULT_DETECTION_OPTIONS
): Promise<ImageDetectionResult> {
  const { img, targetW, targetH, candidates } = await extractBuildingCandidates(
    dataUrl,
    options.minAreaPx,
    options.maxAreaPx
  )

  const filtered = candidates.filter((b) => b.confidence >= options.minConfidence)

  const outCanvas = document.createElement('canvas')
  outCanvas.width = targetW
  outCanvas.height = targetH
  const ctx = outCanvas.getContext('2d')
  if (!ctx) throw new Error('Contexto Canvas indisponível.')

  ctx.drawImage(img, 0, 0, targetW, targetH)
  ctx.lineWidth = 1.6
  ctx.font = 'bold 10px Arial, sans-serif'

  for (const b of filtered) {
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)'
    ctx.strokeRect(b.x + 1, b.y + 1, Math.max(2, b.w - 2), Math.max(2, b.h - 2))
    ctx.strokeStyle = '#EF4444'
    ctx.strokeRect(b.x, b.y, b.w, b.h)

    const label = b.confidence.toFixed(2)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)'
    ctx.fillRect(b.x, Math.max(0, b.y - 11), 24, 11)
    ctx.fillStyle = '#FACC15'
    ctx.fillText(label, b.x + 2, Math.max(9, b.y - 2))
  }

  ctx.fillStyle = 'rgba(0, 0, 0, 0.78)'
  ctx.fillRect(0, 0, targetW, 28)
  ctx.fillStyle = '#FFFFFF'
  ctx.font = 'bold 14px Arial, sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText(`Edificações Detectadas — Ano ${yearLabel} (Limiar ≥ ${options.minConfidence.toFixed(2)})`, 10, 19)
  ctx.textAlign = 'right'
  ctx.fillStyle = '#FACC15'
  ctx.fillText(`Detectadas: ${filtered.length}`, targetW - 10, 19)

  return {
    buildings: filtered,
    count: filtered.length,
    annotatedDataUrl: outCanvas.toDataURL('image/jpeg', 0.90),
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
