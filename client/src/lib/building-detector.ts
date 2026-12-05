export type BorderMaskColor = 'none' | 'yellow' | 'red' | 'cyan'

export interface DetectedBuilding {
  cx: number // normalized 0..1 in image
  cy: number // normalized 0..1 in image
  relCx?: number // normalized 0..1 inside its own polygon (cancels camera pan/zoom!)
  relCy?: number
  x: number
  y: number
  w: number
  h: number
  area: number
  rectangularity: number // oriented bounding box fill ratio (0..1)
  roofType: 'branco' | 'cinza' | 'laranja'
  confidence: number
  polygonIndex?: number // 1-based when border mask mode is active
  polygon: Array<{ x: number; y: number }> // segmented roof contour in target canvas px
}

export interface DrawnPolygonRegion {
  index: number // 1-based (stabilized across years)
  hull: Array<[number, number]>
  bbox: [number, number, number, number] // minX, minY, maxX, maxY
  cx: number // normalized 0..1
  cy: number // normalized 0..1
  areaPx: number
}

export interface EnabledRoofColors {
  branco: boolean
  cinza: boolean
  laranja: boolean
}

export interface DetectionOptions {
  minConfidence: number // 0.45 .. 0.85 (default 0.56)
  minAreaPx: number     // default 16
  maxAreaPx: number     // default 28000
  minRectangularity?: number // 0.35 .. 0.75 (default 0.52)
  minEdgeContrast?: number   // 0.08 .. 0.35 (default 0.16)
  enabledColors?: EnabledRoofColors
  borderColor?: BorderMaskColor
  referencePolygons?: DrawnPolygonRegion[]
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
  minConfidence: 0.56,
  minAreaPx: 32,
  maxAreaPx: 28000,
  minRectangularity: 0.44,
  minEdgeContrast: 0.16,
  enabledColors: { branco: true, cinza: true, laranja: true },
  borderColor: 'none',
}

export function loadImage(dataUrl: string): Promise<HTMLImageElement> {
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
 * Extracts drawn polygons and optionally aligns their IDs (Área 1..N) to referencePolygons
 * from the first year so Área 5 and Área 6 never swap across years.
 */
export function extractDrawnPolygons(
  data: Uint8ClampedArray,
  targetW: number,
  targetH: number,
  borderColor: BorderMaskColor,
  referencePolygons?: DrawnPolygonRegion[]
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

  // Stabilize polygon numbering against Year 1 reference polygons via nearest-centroid matching
  if (referencePolygons && referencePolygons.length > 0) {
    const usedRef = new Set<number>()
    let nextExtra = referencePolygons.length + 1
    // Compute pairs sorted by distance so closest matches lock first
    const pairs: Array<{ rIdx: number; refIdx: number; dist: number }> = []
    regions.forEach((reg, rIdx) => {
      referencePolygons.forEach((ref, refIdx) => {
        pairs.push({ rIdx, refIdx, dist: Math.hypot(reg.cx - ref.cx, reg.cy - ref.cy) })
      })
    })
    pairs.sort((a, b) => a.dist - b.dist)
    const assignedRegion = new Set<number>()
    for (const pair of pairs) {
      if (assignedRegion.has(pair.rIdx) || usedRef.has(pair.refIdx)) continue
      if (pair.dist <= 0.18) {
        regions[pair.rIdx].index = referencePolygons[pair.refIdx].index
        assignedRegion.add(pair.rIdx)
        usedRef.add(pair.refIdx)
      }
    }
    regions.forEach((reg) => {
      if (reg.index === 0) reg.index = nextExtra++
    })
    regions.sort((a, b) => a.index - b.index)
  } else {
    regions.sort((a, b) => a.cx + a.cy * 0.25 - (b.cx + b.cy * 0.25))
    regions.forEach((r, idx) => {
      r.index = idx + 1
    })
  }

  return regions
}

function computeBoxStretch(
  data: Uint8ClampedArray,
  targetW: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
) {
  const histR = new Uint32Array(256)
  const histG = new Uint32Array(256)
  const histB = new Uint32Array(256)
  let validCount = 0

  for (let y = y0; y <= y1; y++) {
    const row = y * targetW
    for (let x = x0; x <= x1; x++) {
      const p = (row + x) * 4
      const r = data[p]
      const g = data[p + 1]
      const b = data[p + 2]
      if (r < 12 && g < 12 && b < 12) continue
      histR[r]++
      histG[g]++
      histB[b]++
      validCount++
    }
  }

  const findBounds = (hist: Uint32Array): [number, number] => {
    if (validCount < 20) return [0, 255]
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
    return [lo, Math.max(lo + 24, hi)]
  }

  return {
    r: findBounds(histR),
    g: findBounds(histG),
    b: findBounds(histB),
  }
}

/**
 * Classifies a normalized RGB pixel strictly as Branco, Cinza (fibrocimento/laje), or Laranja (cerâmica),
 * aggressively rejecting green vegetation, brownish/yellowish bare soil clearings, and dark asphalt.
 */
function scoreRoofPixel(
  r: number,
  g: number,
  b: number
): { score: number; roofType: 'branco' | 'cinza' | 'laranja' | null } {
  const [h, s, v] = rgbToHsv(r, g, b)
  const exg = (2 * g - r - b) / 255

  // Strong vegetation & deep shadow rejection
  if (exg > 0.08 || (h >= 58 && h <= 168 && s > 0.19)) return { score: 0, roofType: null }
  if (v < 0.27) return { score: 0, roofType: null }
  // Reject dull brownish/yellowish bare Cerrado soil
  if (h >= 29 && h <= 56 && s > 0.22 && v < 0.65) return { score: 0, roofType: null }

  // 1. TELHADO BRANCO / METÁLICO (high brightness, low saturation)
  if (v >= 0.66 && s <= 0.20) {
    return { score: Math.min(1, 0.76 + (v - 0.66) * 0.7), roofType: 'branco' }
  }

  // 2. TELHADO CINZA / FIBROCIMENTO / LAJE / GALPÃO (neutral gray including weathered roofs)
  const maxChannelDiff = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b))
  if (v >= 0.29 && v <= 0.84 && s <= 0.21 && maxChannelDiff <= 36 && exg <= 0.05) {
    return { score: Math.min(1, 0.62 + (0.18 - s) * 1.15), roofType: 'cinza' }
  }

  // 3. TELHADO LARANJA / CERÂMICA / TERRACOTA
  if (h >= 5 && h <= 28 && s >= 0.24 && s <= 0.82 && v >= 0.36 && v <= 0.90 && r - g >= 14 && g - b >= 6) {
    return { score: Math.min(1, 0.64 + ((r - g) / 255) * 0.48), roofType: 'laranja' }
  }

  return { score: 0, roofType: null }
}

/**
 * Douglas-Peucker polygon simplification for clean architectural roof contours.
 */
function simplifyPolygon(pts: Array<{ x: number; y: number }>, epsilon: number): Array<{ x: number; y: number }> {
  if (pts.length <= 4) return pts
  const sqDistToSeg = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
    let dx = b.x - a.x
    let dy = b.y - a.y
    if (dx !== 0 || dy !== 0) {
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)
      if (t > 1) { a = b } else if (t > 0) { a = { x: a.x + dx * t, y: a.y + dy * t } }
    }
    dx = p.x - a.x
    dy = p.y - a.y
    return dx * dx + dy * dy
  }
  const epsSq = epsilon * epsilon
  const recurse = (arr: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> => {
    let maxD = 0
    let idx = 0
    const first = arr[0]
    const last = arr[arr.length - 1]
    for (let i = 1; i < arr.length - 1; i++) {
      const d = sqDistToSeg(arr[i], first, last)
      if (d > maxD) {
        maxD = d
        idx = i
      }
    }
    if (maxD > epsSq) {
      const left = recurse(arr.slice(0, idx + 1))
      const right = recurse(arr.slice(idx))
      return left.slice(0, -1).concat(right)
    }
    return [first, last]
  }
  const simplified = recurse([...pts, pts[0]])
  if (simplified.length > 1) simplified.pop()
  return simplified.length >= 3 ? simplified : pts
}

/**
 * Extracts exact outer boundary polygon of a connected roof component using Moore-Neighbor tracing
 * + Douglas-Peucker simplification (gives real rotated/L-shaped roof silhouettes, never clunky BBoxes!).
 */
export function extractComponentPolygon(
  xs: number[],
  ys: number[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): Array<{ x: number; y: number }> {
  const bw = maxX - minX + 1
  const bh = maxY - minY + 1
  const gw = bw + 2
  const gh = bh + 2
  const grid = new Uint8Array(gw * gh)

  let startX = -1
  let startY = -1
  for (let i = 0; i < xs.length; i++) {
    const lx = xs[i] - minX + 1
    const ly = ys[i] - minY + 1
    grid[ly * gw + lx] = 1
    if (startY === -1 || ly < startY || (ly === startY && lx < startX)) {
      startX = lx
      startY = ly
    }
  }

  const dx = [-1, -1, 0, 1, 1, 1, 0, -1]
  const dy = [0, -1, -1, -1, 0, 1, 1, 1]

  const contour: Array<{ x: number; y: number }> = []
  let cx = startX
  let cy = startY
  let backDir = 0
  const maxSteps = Math.min(4000, xs.length * 4 + 32)

  for (let step = 0; step < maxSteps; step++) {
    contour.push({ x: cx - 1 + minX, y: cy - 1 + minY })
    let found = false
    for (let k = 1; k <= 8; k++) {
      const dir = (backDir + k) & 7
      const nx = cx + dx[dir]
      const ny = cy + dy[dir]
      if (nx >= 0 && nx < gw && ny >= 0 && ny < gh && grid[ny * gw + nx] === 1) {
        cx = nx
        cy = ny
        backDir = (dir + 4) & 7
        found = true
        break
      }
    }
    if (!found || (cx === startX && cy === startY && step > 1)) break
  }

  if (contour.length >= 4) {
    const eps = Math.max(1.1, Math.min(2.4, Math.sqrt(xs.length) * 0.065))
    const simp = simplifyPolygon(contour, eps)
    if (simp.length >= 3) return simp
  }

  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ]
}

/**
 * Draws a segmented roof polygon with translucent fill, crisp contour stroke, and confidence badge right beside it.
 */
export function drawSegmentedRoof(
  ctx: CanvasRenderingContext2D,
  polygon: Array<{ x: number; y: number }>,
  confidence: number,
  fontSize = 10,
  minBannerY = 30
) {
  if (polygon.length < 3) return
  ctx.save()
  ctx.beginPath()
  ctx.moveTo(polygon[0].x, polygon[0].y)
  for (let i = 1; i < polygon.length; i++) {
    ctx.lineTo(polygon[i].x, polygon[i].y)
  }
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

  let topPt = polygon[0]
  for (const pt of polygon) {
    if (pt.y < topPt.y || (pt.y === topPt.y && pt.x < topPt.x)) topPt = pt
  }
  const lbl = confidence.toFixed(2)
  ctx.font = `bold ${fontSize}px Arial, sans-serif`
  const pillW = Math.ceil(ctx.measureText(lbl).width) + 6
  const pillH = fontSize + 4
  const px = Math.max(2, topPt.x - Math.round(pillW / 2))
  const py = Math.max(minBannerY + 2, topPt.y - pillH - 2)

  ctx.fillStyle = 'rgba(0, 0, 0, 0.78)'
  ctx.fillRect(px, py, pillW, pillH)
  ctx.fillStyle = '#FACC15'
  ctx.textAlign = 'left'
  ctx.fillText(lbl, px + 3, py + fontSize)
  ctx.restore()
}

/**
 * Computes Oriented Bounding Box (OBB) rectangularity & aspect ratio using 2nd-order central moments,
 * so rotated square/rectangular houses score high (>=0.56) while amorphous soil clearings/trash fail!
 */
function computeOrientedRectangleMetrics(
  xs: number[],
  ys: number[],
  meanX: number,
  meanY: number
): { rectangularity: number; aspect: number } {
  const n = xs.length
  if (n < 4) return { rectangularity: 0, aspect: 99 }

  let mu20 = 0
  let mu02 = 0
  let mu11 = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    mu20 += dx * dx
    mu02 += dy * dy
    mu11 += dx * dy
  }

  const theta = 0.5 * Math.atan2(2 * mu11, mu20 - mu02)
  const cosT = Math.cos(theta)
  const sinT = Math.sin(theta)

  let minU = Infinity
  let maxU = -Infinity
  let minV = Infinity
  let maxV = -Infinity
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX
    const dy = ys[i] - meanY
    const u = dx * cosT + dy * sinT
    const v = -dx * sinT + dy * cosT
    if (u < minU) minU = u
    if (u > maxU) maxU = u
    if (v < minV) minV = v
    if (v > maxV) maxV = v
  }

  const obbW = maxU - minU + 1
  const obbH = maxV - minV + 1
  const rectangularity = n / Math.max(1, obbW * obbH)
  const aspect = Math.max(obbW, obbH) / Math.max(1, Math.min(obbW, obbH))
  return { rectangularity, aspect }
}

async function extractBuildingCandidates(
  dataUrl: string,
  minAreaPx: number,
  maxAreaPx: number,
  borderColor: BorderMaskColor = 'none',
  referencePolygons?: DrawnPolygonRegion[],
  minRectangularity = 0.52,
  minEdgeContrast = 0.16,
  enabledColors: EnabledRoofColors = { branco: true, cinza: true, laranja: true }
): Promise<{
  img: HTMLImageElement
  targetW: number
  targetH: number
  polygons: DrawnPolygonRegion[]
  candidates: DetectedBuilding[]
}> {
  const img = await loadImage(dataUrl)
  const targetW = Math.min(960, img.naturalWidth || img.width || 960)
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

  const polygons = extractDrawnPolygons(data, targetW, targetH, borderColor, referencePolygons)

  // Precompute global stretch AND local per-polygon stretches (fixes dry-season 2026 under-detection!)
  const globalStretch = computeBoxStretch(data, targetW, 0, 0, targetW - 1, targetH - 1)
  const polyStretches = polygons.map((poly) =>
    computeBoxStretch(data, targetW, poly.bbox[0], poly.bbox[1], poly.bbox[2], poly.bbox[3])
  )

  const norm = (val: number, [lo, hi]: [number, number]) =>
    Math.max(0, Math.min(255, ((val - lo) / (hi - lo)) * 255))

  const gray = new Float32Array(totalPx)
  const roofScore = new Float32Array(totalPx)
  const roofKind = new Uint8Array(totalPx) // 1=branco, 2=cinza, 3=laranja

  for (let i = 0; i < totalPx; i++) {
    const p = i * 4
    const r0 = data[p]
    const g0 = data[p + 1]
    const b0 = data[p + 2]

    if (r0 < 14 && g0 < 14 && b0 < 14) continue
    if (borderColor !== 'none' && isBorderColorPixel(r0, g0, b0, borderColor)) continue

    const y = Math.floor(i / targetW)
    const x = i - y * targetW
    if (y < targetH * 0.02 || y > targetH * 0.96) continue

    // Use local polygon stretch when inside a masked polygon
    let stretch = globalStretch
    if (polygons.length > 0) {
      let insideAny = false
      for (let k = 0; k < polygons.length; k++) {
        const bb = polygons[k].bbox
        if (x >= bb[0] && x <= bb[2] && y >= bb[1] && y <= bb[3]) {
          stretch = polyStretches[k]
          insideAny = true
          break
        }
      }
      if (!insideAny) continue
    }

    const r = norm(r0, stretch.r)
    const g = norm(g0, stretch.g)
    const b = norm(b0, stretch.b)
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b

    const scored = scoreRoofPixel(r, g, b)
    if (scored.score > 0 && scored.roofType && enabledColors[scored.roofType]) {
      roofScore[i] = scored.score
      roofKind[i] = scored.roofType === 'branco' ? 1 : scored.roofType === 'cinza' ? 2 : 3
    }
  }

  // Sobel edge magnitude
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
      edge[idx] = Math.min(1, Math.hypot(gx, gy) / 380)
    }
  }

  // Binary roof mask + light 3x3 opening (preserves small 10-20px roofs while removing 1-2px speckles)
  const mask = new Uint8Array(totalPx)
  for (let i = 0; i < totalPx; i++) {
    if (roofScore[i] >= 0.56) mask[i] = 1
  }

  const opened = new Uint8Array(totalPx)
  for (let y = 1; y < targetH - 1; y++) {
    const row = y * targetW
    for (let x = 1; x < targetW - 1; x++) {
      const idx = row + x
      if (!mask[idx]) continue
      let n4 = mask[idx - 1] + mask[idx + 1] + mask[idx - targetW] + mask[idx + targetW]
      if (n4 >= 2) opened[idx] = 1
    }
  }
  // 2-pass morphological closing (dilate -> erode) merges two-slope roofs/galpões split by ridge shadows or vents
  const dilated1 = new Uint8Array(opened)
  for (let y = 1; y < targetH - 1; y++) {
    const row = y * targetW
    for (let x = 1; x < targetW - 1; x++) {
      const idx = row + x
      if (opened[idx]) continue
      if (
        opened[idx - 1] || opened[idx + 1] || opened[idx - targetW] || opened[idx + targetW] ||
        (opened[idx - targetW - 1] && opened[idx + targetW + 1]) ||
        (opened[idx - targetW + 1] && opened[idx + targetW - 1])
      ) {
        dilated1[idx] = 1
      }
    }
  }
  const cleanMask = new Uint8Array(dilated1)
  for (let y = 1; y < targetH - 1; y++) {
    const row = y * targetW
    for (let x = 1; x < targetW - 1; x++) {
      const idx = row + x
      if (!dilated1[idx]) continue
      const n4 = dilated1[idx - 1] + dilated1[idx + 1] + dilated1[idx - targetW] + dilated1[idx + targetW]
      if (n4 < 3 && !opened[idx]) cleanMask[idx] = 0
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

    const xs: number[] = []
    const ys: number[] = []
    let minX = targetW
    let minY = targetH
    let maxX = 0
    let maxY = 0
    let scoreSum = 0
    let boundaryEdgeSum = 0
    let boundaryCount = 0
    let graySum = 0
    let graySqSum = 0
    let cBranco = 0
    let cCinza = 0
    let cLaranja = 0

    while (head < tail) {
      const cur = queue[head++]
      const cy = Math.floor(cur / targetW)
      const cx = cur - cy * targetW

      xs.push(cx)
      ys.push(cy)
      scoreSum += roofScore[cur]
      graySum += gray[cur]
      graySqSum += gray[cur] * gray[cur]
      if (roofKind[cur] === 1) cBranco++
      else if (roofKind[cur] === 2) cCinza++
      else if (roofKind[cur] === 3) cLaranja++

      if (cx < minX) minX = cx
      if (cx > maxX) maxX = cx
      if (cy < minY) minY = cy
      if (cy > maxY) maxY = cy

      let isBoundary = false
      const neighbors = [
        cx > 0 ? cur - 1 : -1,
        cx < targetW - 1 ? cur + 1 : -1,
        cy > 0 ? cur - targetW : -1,
        cy < targetH - 1 ? cur + targetW : -1,
      ]
      for (const ni of neighbors) {
        if (ni === -1 || !cleanMask[ni]) {
          isBoundary = true
        } else if (!visited[ni]) {
          visited[ni] = 1
          queue[tail++] = ni
        }
      }
      if (isBoundary) {
        boundaryEdgeSum += edge[cur]
        boundaryCount++
      }
    }

    const area = xs.length
    if (area < minAreaPx || area > maxAreaPx) continue

    const meanX = xs.reduce((a, b) => a + b, 0) / area
    const meanY = ys.reduce((a, b) => a + b, 0) / area

    // User-controlled Oriented Square/Rectangle Shape Filter (large L-shaped/galpão roofs >= 200px² get relaxed floor)
    const { rectangularity, aspect } = computeOrientedRectangleMetrics(xs, ys, meanX, meanY)
    const effectiveMinRect = area >= 200 ? Math.max(0.30, minRectangularity - 0.16) : minRectangularity
    if (rectangularity < effectiveMinRect || aspect > 4.2) continue

    // User-controlled Perimeter Edge Contrast (Sobel) (large roofs have slightly lower avg edge due to long perimeter)
    const avgBoundaryEdge = boundaryEdgeSum / Math.max(1, boundaryCount)
    const effectiveMinEdge = area >= 200 ? Math.max(0.08, minEdgeContrast * 0.75) : minEdgeContrast
    if (avgBoundaryEdge < effectiveMinEdge) continue

    // Reject sparse grass clearings strictly on the ACTUAL component pixels (never axis-aligned corners!)
    let greenPixels = 0
    for (let k = 0; k < area; k++) {
      const bp = (ys[k] * targetW + xs[k]) * 4
      const exgPx = (2 * data[bp + 1] - data[bp] - data[bp + 2]) / 255
      if (exgPx > 0.05) greenPixels++
    }
    if (greenPixels / area > 0.22) continue

    const grayMean = graySum / area
    const grayStd = Math.sqrt(Math.max(0, graySqSum / area - grayMean * grayMean))
    // High interior luminance scatter = trash pile / mixed rubble
    const uniformityBonus = Math.max(0, Math.min(1, 1 - (grayStd - 18) / 48))

    // Polygon mask containment + polygon-relative normalized coordinates
    let polyIdx: number | undefined
    let relCx: number | undefined
    let relCy: number | undefined
    if (polygons.length > 0) {
      const hitPoly = polygons.find((poly) => pointInPolygon(meanX, meanY, poly.hull))
      if (!hitPoly) continue
      polyIdx = hitPoly.index
      const pw = Math.max(1, hitPoly.bbox[2] - hitPoly.bbox[0])
      const ph = Math.max(1, hitPoly.bbox[3] - hitPoly.bbox[1])
      relCx = (meanX - hitPoly.bbox[0]) / pw
      relCy = (meanY - hitPoly.bbox[1]) / ph
    }

    const avgSpectral = scoreSum / area
    const rectScore = Math.min(1, (rectangularity - 0.35) / 0.50)
    const edgeScore = Math.min(1, avgBoundaryEdge * 2.2)

    const confidence = Math.min(
      0.98,
      Math.max(0.40, 0.36 * avgSpectral + 0.30 * rectScore + 0.22 * edgeScore + 0.12 * uniformityBonus)
    )

    const roofType: 'branco' | 'cinza' | 'laranja' =
      cLaranja >= cBranco && cLaranja >= cCinza
        ? 'laranja'
        : cBranco >= cCinza
        ? 'branco'
        : 'cinza'

    const polygon = extractComponentPolygon(xs, ys, minX, minY, maxX, maxY)
    candidates.push({
      cx: meanX / targetW,
      cy: meanY / targetH,
      relCx,
      relCy,
      x: minX,
      y: minY,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
      area,
      rectangularity,
      roofType,
      confidence,
      polygonIndex: polyIdx,
      polygon,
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
  let refPolys: DrawnPolygonRegion[] | undefined
  let maxPolys = 0

  for (const item of images) {
    const { candidates, polygons } = await extractBuildingCandidates(
      item.dataUrl,
      8,
      maxAreaPx,
      borderColor,
      refPolys
    )
    if (!refPolys && polygons.length > 0) refPolys = polygons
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
    const midRangeBonus = pt.threshold >= 0.52 && pt.threshold <= 0.66 ? 15 : 0
    const rank = pt.stabilityScore + countPenalty + midRangeBonus
    if (rank > bestRank) {
      bestRank = rank
      best = pt
    }
  }

  const areaSteps = [8, 12, 16, 22, 32, 48]
  const areaDistribution: AreaPreviewPoint[] = areaSteps.map((minArea) => ({
    minAreaPx: minArea,
    ...calcStats(
      perImageAll.map(
        (list) => list.filter((b) => b.area >= minArea && b.confidence >= best.threshold).length
      )
    ),
  }))

  const viableArea = areaDistribution.filter((a) => a.avgCount >= 1)
  let bestArea = viableArea[0] || areaDistribution[2]
  let bestAreaRank = -Infinity
  for (const pt of viableArea) {
    const midBonus = pt.minAreaPx >= 12 && pt.minAreaPx <= 24 ? 12 : 0
    const rank = pt.stabilityScore + midBonus
    if (rank > bestAreaRank) {
      bestAreaRank = rank
      bestArea = pt
    }
  }

  const sortedScores = [...allScores].sort((a, b) => a - b)
  const p40 = sortedScores[Math.floor(sortedScores.length * 0.40)] ?? 0.52
  const p78 = sortedScores[Math.floor(sortedScores.length * 0.78)] ?? 0.66
  const recMin = Number(Math.max(0.46, Math.min(best.threshold - 0.04, p40)).toFixed(2))
  const recMax = Number(Math.min(0.76, Math.max(best.threshold + 0.04, p78)).toFixed(2))

  const maskNote =
    borderColor !== 'none'
      ? maxPolys > 0
        ? `Máscara local ativa (${maxPolys} polígono(s)). `
        : `Nenhuma borda encontrada na cor selecionada (usando imagem inteira). `
      : ''

  const summary =
    allScores.length === 0
      ? `${maskNote}Nenhum telhado retangular (branco/cinza/laranja) encontrado. Tente diminuir o Tamanho Mínimo.`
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
  const targetW = Math.min(960, img.naturalWidth || img.width || 960)
  const scale = targetW / (img.naturalWidth || img.width || targetW)
  const targetH = Math.max(100, Math.round((img.naturalHeight || img.height || 600) * scale))

  const outCanvas = document.createElement('canvas')
  outCanvas.width = targetW
  outCanvas.height = targetH
  const ctx = outCanvas.getContext('2d')
  if (!ctx) return dataUrl

  ctx.drawImage(img, 0, 0, targetW, targetH)

  for (const poly of polygons) {
    if (poly.hull.length < 3) continue
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(poly.hull[0][0], poly.hull[0][1])
    for (let i = 1; i < poly.hull.length; i++) ctx.lineTo(poly.hull[i][0], poly.hull[i][1])
    ctx.closePath()
    ctx.fillStyle = 'rgba(34, 211, 238, 0.11)'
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

  for (const b of buildings) {
    const poly =
      b.polygon && b.polygon.length >= 3
        ? b.polygon
        : [
            { x: b.x, y: b.y },
            { x: b.x + b.w, y: b.y },
            { x: b.x + b.w, y: b.y + b.h },
            { x: b.x, y: b.y + b.h },
          ]
    drawSegmentedRoof(ctx, poly, b.confidence, 10, 30)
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
    options.borderColor || 'none',
    options.referencePolygons,
    options.minRectangularity ?? DEFAULT_DETECTION_OPTIONS.minRectangularity,
    options.minEdgeContrast ?? DEFAULT_DETECTION_OPTIONS.minEdgeContrast,
    options.enabledColors ?? DEFAULT_DETECTION_OPTIONS.enabledColors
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

/**
 * Estimates median global (dx, dy) camera shift between two non-georeferenced PNGs
 * using nearest-neighbor building centroid displacements, eliminating false removals!
 */
function estimateGlobalShift(
  prev: DetectedBuilding[],
  curr: DetectedBuilding[]
): { dx: number; dy: number } {
  if (prev.length === 0 || curr.length === 0) return { dx: 0, dy: 0 }
  const dxs: number[] = []
  const dys: number[] = []
  for (const bC of curr) {
    let bestD = 0.08
    let bestP: DetectedBuilding | null = null
    for (const bP of prev) {
      const d = Math.hypot(bC.cx - bP.cx, bC.cy - bP.cy)
      if (d < bestD) {
        bestD = d
        bestP = bP
      }
    }
    if (bestP) {
      dxs.push(bC.cx - bestP.cx)
      dys.push(bC.cy - bestP.cy)
    }
  }
  if (dxs.length < 3) return { dx: 0, dy: 0 }
  dxs.sort((a, b) => a - b)
  dys.sort((a, b) => a - b)
  const mid = Math.floor(dxs.length / 2)
  return { dx: dxs[mid], dy: dys[mid] }
}

/**
 * Temporal matching with:
 * - Polygon-relative coordinate matching when polygons are active (immune to camera pan/zoom!)
 * - Global translation shift estimation when in full-image mode (eliminates false removals!)
 */
export function computeTemporalChanges(
  yearlyDetections: Array<{ year: number; buildings: DetectedBuilding[] }>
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
    const usePolyRelative =
      curr.buildings.some((b) => typeof b.relCx === 'number') &&
      prev.buildings.some((b) => typeof b.relCx === 'number')

    const shift = usePolyRelative ? { dx: 0, dy: 0 } : estimateGlobalShift(prev.buildings, curr.buildings)
    const matchRadius = usePolyRelative ? 0.14 : 0.036

    // Optimal greedy matching sorted by shortest distance
    const candidatePairs: Array<{ cIdx: number; pIdx: number; dist: number }> = []
    curr.buildings.forEach((bC, cIdx) => {
      prev.buildings.forEach((bP, pIdx) => {
        if (usePolyRelative && bC.polygonIndex !== bP.polygonIndex) return
        const dist = usePolyRelative
          ? Math.hypot((bC.relCx ?? 0) - (bP.relCx ?? 0), (bC.relCy ?? 0) - (bP.relCy ?? 0))
          : Math.hypot(bC.cx - shift.dx - bP.cx, bC.cy - shift.dy - bP.cy)
        if (dist <= matchRadius) {
          candidatePairs.push({ cIdx, pIdx, dist })
        }
      })
    })
    candidatePairs.sort((a, b) => a.dist - b.dist)

    const matchedCurr = new Set<number>()
    const matchedPrev = new Set<number>()
    for (const pair of candidatePairs) {
      if (matchedCurr.has(pair.cIdx) || matchedPrev.has(pair.pIdx)) continue
      matchedCurr.add(pair.cIdx)
      matchedPrev.add(pair.pIdx)
    }

    const added = Math.max(0, curr.buildings.length - matchedCurr.size)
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


/**
 * Renders a zoomed-in, cropped historical image focused STRICTLY on one specific polygon (e.g., UGM 629),
 * showing ONLY that polygon's outline, its own detected buildings, and its own Total / +Novas / -Removidas banner.
 */
export interface CroppedPolygonBundle {
  annotatedDataUrl: string
  cleanBgDataUrl: string
  autoBoxes: Array<{
    x: number
    y: number
    w: number
    h: number
    confidence: number
    polygon: Array<{ x: number; y: number }>
  }>
}

export async function renderCroppedPolygonBundle(
  dataUrl: string,
  yearLabel: string,
  polygon: DrawnPolygonRegion,
  buildingsInPoly: DetectedBuilding[],
  minConfidence: number,
  ugmLabel: string,
  delta?: { added: number; removed: number }
): Promise<CroppedPolygonBundle> {
  const img = await loadImage(dataUrl)
  const fullW = img.naturalWidth || img.width || 960
  const fullH = img.naturalHeight || img.height || 600
  const analysisW = Math.min(960, fullW)
  const scaleBack = fullW / analysisW

  const [bx0, by0, bx1, by1] = polygon.bbox
  const bw = Math.max(20, bx1 - bx0)
  const bh = Math.max(20, by1 - by0)
  const padX = Math.round(bw * 0.45)
  const padY = Math.round(bh * 0.45)

  const cropX0 = Math.max(0, Math.round((bx0 - padX) * scaleBack))
  const cropY0 = Math.max(0, Math.round((by0 - padY) * scaleBack))
  const cropX1 = Math.min(fullW, Math.round((bx1 + padX) * scaleBack))
  const cropY1 = Math.min(fullH, Math.round((by1 + padY) * scaleBack))
  const cropW = Math.max(40, cropX1 - cropX0)
  const cropH = Math.max(40, cropY1 - cropY0)

  const outW = 900
  const outH = Math.max(420, Math.min(720, Math.round((cropH / cropW) * outW)))
  const outCanvas = document.createElement('canvas')
  outCanvas.width = outW
  outCanvas.height = outH
  const ctx = outCanvas.getContext('2d')
  if (!ctx) return { annotatedDataUrl: dataUrl, cleanBgDataUrl: dataUrl, autoBoxes: [] }

  ctx.drawImage(img, cropX0, cropY0, cropW, cropH, 0, 0, outW, outH)

  const mapX = (ax: number) => ((ax * scaleBack - cropX0) / cropW) * outW
  const mapY = (ay: number) => ((ay * scaleBack - cropY0) / cropH) * outH

  // Draw ONLY this polygon's outline
  if (polygon.hull.length >= 3) {
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(mapX(polygon.hull[0][0]), mapY(polygon.hull[0][1]))
    for (let i = 1; i < polygon.hull.length; i++) {
      ctx.lineTo(mapX(polygon.hull[i][0]), mapY(polygon.hull[i][1]))
    }
    ctx.closePath()
    ctx.fillStyle = 'rgba(34, 211, 238, 0.10)'
    ctx.fill()
    ctx.lineWidth = 3
    ctx.strokeStyle = '#FACC15'
    ctx.stroke()
    ctx.restore()
  }

  // Save clean cropped background BEFORE drawing segmented roofs (for erasable segments in ImageAnnotationEditor)
  const cleanBgDataUrl = outCanvas.toDataURL('image/jpeg', 0.92)

  // Map each detected building's segmented polygon to crop coordinates and draw ONLY the segment + confidence badge
  const mappedBoxes: CroppedPolygonBundle['autoBoxes'] = []
  for (const b of buildingsInPoly) {
    const rx = mapX(b.x)
    const ry = mapY(b.y)
    const rw = Math.max(8, mapX(b.x + b.w) - rx)
    const rh = Math.max(8, mapY(b.y + b.h) - ry)
    const mappedPoly =
      b.polygon && b.polygon.length >= 3
        ? b.polygon.map((pt) => ({ x: mapX(pt.x), y: mapY(pt.y) }))
        : [
            { x: rx, y: ry },
            { x: rx + rw, y: ry },
            { x: rx + rw, y: ry + rh },
            { x: rx, y: ry + rh },
          ]
    drawSegmentedRoof(ctx, mappedPoly, b.confidence, 12, 34)
    mappedBoxes.push({
      x: rx,
      y: ry,
      w: rw,
      h: rh,
      confidence: b.confidence,
      polygon: mappedPoly,
    })
  }

  // Top banner dedicated to this specific UGM
  ctx.fillStyle = 'rgba(0, 0, 0, 0.84)'
  ctx.fillRect(0, 0, outW, 34)
  ctx.fillStyle = '#FFFFFF'
  ctx.font = 'bold 14px Arial, sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText(`${ugmLabel} — Ano ${yearLabel} (Limiar ≥ ${minConfidence.toFixed(2)})`, 12, 22)
  ctx.textAlign = 'right'
  ctx.fillStyle = '#FACC15'
  if (delta) {
    ctx.fillText(
      `Total: ${buildingsInPoly.length}   |   +${delta.added} Novas   |   -${delta.removed} Removidas`,
      outW - 12,
      22
    )
  } else {
    ctx.fillText(`Detectadas: ${buildingsInPoly.length}`, outW - 12, 22)
  }

  return {
    annotatedDataUrl: outCanvas.toDataURL('image/jpeg', 0.91),
    cleanBgDataUrl,
    autoBoxes: mappedBoxes,
  }
}

export async function renderCroppedPolygonImage(
  dataUrl: string,
  yearLabel: string,
  polygon: DrawnPolygonRegion,
  buildingsInPoly: DetectedBuilding[],
  minConfidence: number,
  ugmLabel: string,
  delta?: { added: number; removed: number }
): Promise<string> {
  const bundle = await renderCroppedPolygonBundle(
    dataUrl,
    yearLabel,
    polygon,
    buildingsInPoly,
    minConfidence,
    ugmLabel,
    delta
  )
  return bundle.annotatedDataUrl
}


/**
 * Renders the clean background image (with optional cyan polygon outlines, WITHOUT baked red auto-boxes)
 * so ImageAnnotationEditor can display automatic boxes as interactive, erasable vector objects!
 */
export async function renderCleanBackgroundImage(
  dataUrl: string,
  polygons: DrawnPolygonRegion[] = []
): Promise<string> {
  const img = await loadImage(dataUrl)
  const targetW = Math.min(960, img.naturalWidth || img.width || 960)
  const scale = targetW / (img.naturalWidth || img.width || targetW)
  const targetH = Math.max(100, Math.round((img.naturalHeight || img.height || 600) * scale))

  const outCanvas = document.createElement('canvas')
  outCanvas.width = targetW
  outCanvas.height = targetH
  const ctx = outCanvas.getContext('2d')
  if (!ctx) return dataUrl

  ctx.drawImage(img, 0, 0, targetW, targetH)
  for (const poly of polygons) {
    if (poly.hull.length < 3) continue
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(poly.hull[0][0], poly.hull[0][1])
    for (let i = 1; i < poly.hull.length; i++) ctx.lineTo(poly.hull[i][0], poly.hull[i][1])
    ctx.closePath()
    ctx.fillStyle = 'rgba(34, 211, 238, 0.08)'
    ctx.fill()
    ctx.lineWidth = 2.4
    ctx.strokeStyle = '#22D3EE'
    ctx.stroke()
    ctx.restore()
  }
  return outCanvas.toDataURL('image/jpeg', 0.92)
}
