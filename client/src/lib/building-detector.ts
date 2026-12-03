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
  minConfidence: number // 0.45 .. 0.85 (default 0.56)
  minAreaPx: number     // default 28 (at 900px analysis width)
  maxAreaPx: number     // default 5500
}

export interface ImageDetectionResult {
  buildings: DetectedBuilding[]
  count: number
  annotatedDataUrl: string
}

export const DEFAULT_DETECTION_OPTIONS: DetectionOptions = {
  minConfidence: 0.56,
  minAreaPx: 28,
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
 * Lightweight browser-native overhead building detector tuned for Google Earth Pro
 * satellite imagery in Cerrado/DF (terracotta ceramic, fiber-cement gray, metallic/white roofs).
 * Combines spectral roof likelihood, Sobel edge energy, morphological filtering,
 * and connected-component geometry scoring.
 */
export async function detectBuildingsInImage(
  dataUrl: string,
  yearLabel: string,
  options: DetectionOptions = DEFAULT_DETECTION_OPTIONS
): Promise<ImageDetectionResult> {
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

  // 1. Grayscale & Roof Spectral Score per pixel
  const gray = new Float32Array(totalPx)
  const roofScore = new Float32Array(totalPx)

  for (let i = 0; i < totalPx; i++) {
    const p = i * 4
    const r = data[p]
    const g = data[p + 1]
    const b = data[p + 2]
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b

    // Skip pure black borders / cropped outside mask
    if (r < 14 && g < 14 && b < 14) continue

    // Ignore Google Earth UI watermark strips at very bottom/top edges
    const y = Math.floor(i / targetW)
    if (y < targetH * 0.03 || y > targetH * 0.94) continue

    const [h, s, v] = rgbToHsv(r, g, b)
    const exg = (2 * g - r - b) / 255 // Excess Green Index (vegetation)

    // Reject green vegetation strongly
    if (exg > 0.06 || (h >= 55 && h <= 170 && s > 0.18)) continue
    // Reject deep shadows / dark asphalt
    if (v < 0.28) continue

    let score = 0
    // Bright metallic / white / concrete roofs
    if (v > 0.62 && s < 0.24) {
      score = 0.72 + (v - 0.62) * 0.65
    }
    // Medium-bright gray / fiber-cement / asbestos roofs
    else if (v >= 0.44 && v <= 0.72 && s < 0.19) {
      score = 0.56 + (0.19 - s) * 1.1
    }
    // Terracotta / ceramic tile roofs (distinct warm hue & moderate-high saturation)
    else if ((h <= 34 || h >= 345) && s >= 0.22 && s <= 0.68 && v >= 0.38 && v <= 0.85) {
      score = 0.62 + (r - g) / 255 * 0.45
    }
    // Blue/cyan roofs or pools/tanks
    else if (h >= 185 && h <= 235 && s >= 0.32 && v >= 0.42) {
      score = 0.58
    }

    roofScore[i] = Math.min(1, score)
  }

  // 2. Sobel Edge Magnitude (buildings have strong local boundary contrast vs smooth bare soil)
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
      edge[idx] = Math.min(1, Math.hypot(gx, gy) / 420)
    }
  }

  // 3. Binary Roof Mask + 3x3 Morphological Opening (erode -> dilate) to remove speckles
  const mask = new Uint8Array(totalPx)
  for (let i = 0; i < totalPx; i++) {
    if (roofScore[i] >= 0.52) mask[i] = 1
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

  // 4. Connected Components Labeling (4-connected BFS) + Geometric & Spectral Confidence Scoring
  const visited = new Uint8Array(totalPx)
  const queue = new Int32Array(totalPx)
  const rawBuildings: DetectedBuilding[] = []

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

    if (area < options.minAreaPx || area > options.maxAreaPx) continue

    const bw = maxX - minX + 1
    const bh = maxY - minY + 1
    const bboxArea = bw * bh
    const fillRatio = area / bboxArea
    const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh))

    // Reject thin linear artifacts (roads, fences, polygon borders)
    if (aspect > 4.2 || fillRatio < 0.30) continue

    const avgSpectral = scoreSum / area
    const avgEdge = edgeSum / area
    const rectBonus = Math.min(1, fillRatio / 0.72)
    const edgeBonus = Math.min(1, avgEdge * 2.6)

    const confidence = Math.min(
      0.98,
      Math.max(0.35, 0.48 * avgSpectral + 0.28 * rectBonus + 0.24 * edgeBonus)
    )

    if (confidence >= options.minConfidence) {
      rawBuildings.push({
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
  }

  // 5. Render Annotated Detection Image (matching UGM 167/2026 visual standard)
  ctx.drawImage(img, 0, 0, targetW, targetH)
  ctx.lineWidth = 1.6
  ctx.font = 'bold 10px Arial, sans-serif'

  for (const b of rawBuildings) {
    // Cyan inner highlight + red bounding box
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.85)'
    ctx.strokeRect(b.x + 1, b.y + 1, Math.max(2, b.w - 2), Math.max(2, b.h - 2))
    ctx.strokeStyle = '#EF4444'
    ctx.strokeRect(b.x, b.y, b.w, b.h)

    // Confidence label in yellow (like SAMGeo output)
    const label = b.confidence.toFixed(2)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)'
    ctx.fillRect(b.x, Math.max(0, b.y - 11), 24, 11)
    ctx.fillStyle = '#FACC15'
    ctx.fillText(label, b.x + 2, Math.max(9, b.y - 2))
  }

  // Top header badge ("Edificações Detectadas — Ano YYYY | Detectadas: N")
  ctx.fillStyle = 'rgba(0, 0, 0, 0.78)'
  ctx.fillRect(0, 0, targetW, 28)
  ctx.fillStyle = '#FFFFFF'
  ctx.font = 'bold 14px Arial, sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText(`Edificações Detectadas — Ano ${yearLabel}`, 10, 19)
  ctx.textAlign = 'right'
  ctx.fillStyle = '#FACC15'
  ctx.fillText(`Detectadas: ${rawBuildings.length}`, targetW - 10, 19)

  return {
    buildings: rawBuildings,
    count: rawBuildings.length,
    annotatedDataUrl: workCanvas.toDataURL('image/jpeg', 0.90),
  }
}

export interface TemporalCountRow {
  year: number
  added: number
  removed: number
  total: number
}

/**
 * Matches detected buildings chronologically across years using normalized centroid proximity
 * to automatically compute Novas (added), Removidas (removed), and Total Existente.
 */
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
