import JSZip from 'jszip'
import type { GeometryMetrics, SimpleGeoJSONFeature } from '@/types/ugm'

function loadBrowserShp(): Promise<(buf: ArrayBuffer) => Promise<any>> {
  const w = window as unknown as { shp?: (buf: ArrayBuffer) => Promise<any> }
  if (w.shp) return Promise.resolve(w.shp)
  return new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://cdn.jsdelivr.net/npm/shpjs@4.0.4/dist/shp.min.js'
    s.onload = () => (w.shp ? resolve(w.shp) : reject(new Error('Falha ao carregar leitor SHP')))
    s.onerror = () => reject(new Error('Falha ao carregar leitor SHP'))
    document.head.appendChild(s)
  })
}

export function uid(prefix = 'ugm'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`
}

export function utm23sToLatLon(easting: number, northing: number): [number, number] {
  const a = 6378137.0
  const f = 1 / 298.257223563
  const k0 = 0.9996
  const e = Math.sqrt(f * (2 - f))
  const e1sq = (e * e) / (1 - e * e)
  const x = easting - 500000.0
  const y = northing - 10000000.0
  const M = y / k0
  const mu = M / (a * (1 - (e * e) / 4 - (3 * Math.pow(e, 4)) / 64 - (5 * Math.pow(e, 6)) / 256))
  const e1 = (1 - Math.sqrt(1 - e * e)) / (1 + Math.sqrt(1 - e * e))
  const J1 = (3 * e1) / 2 - (27 * Math.pow(e1, 3)) / 32
  const J2 = (21 * e1 * e1) / 16 - (55 * Math.pow(e1, 4)) / 32
  const J3 = (151 * Math.pow(e1, 3)) / 96
  const J4 = (1097 * Math.pow(e1, 4)) / 512
  const fp = mu + J1 * Math.sin(2 * mu) + J2 * Math.sin(4 * mu) + J3 * Math.sin(6 * mu) + J4 * Math.sin(8 * mu)
  const C1 = e1sq * Math.pow(Math.cos(fp), 2)
  const T1 = Math.pow(Math.tan(fp), 2)
  const R1 = (a * (1 - e * e)) / Math.pow(1 - e * e * Math.pow(Math.sin(fp), 2), 1.5)
  const N1 = a / Math.sqrt(1 - e * e * Math.pow(Math.sin(fp), 2))
  const D = x / (N1 * k0)
  const Q1 = (N1 * Math.tan(fp)) / R1
  const Q2 = (D * D) / 2
  const Q3 = ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * e1sq) * Math.pow(D, 4)) / 24
  const Q4 = ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 3 * C1 * C1 - 252 * e1sq) * Math.pow(D, 6)) / 720
  const lat = fp - Q1 * (Q2 - Q3 + Q4)
  const Q5 = D
  const Q6 = ((1 + 2 * T1 + C1) * Math.pow(D, 3)) / 6
  const Q7 = ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * e1sq + 24 * T1 * T1) * Math.pow(D, 5)) / 120
  const lon0 = (-45 * Math.PI) / 180
  const lon = lon0 + (Q5 - Q6 + Q7) / Math.cos(fp)
  return [(lat * 180) / Math.PI, (lon * 180) / Math.PI]
}

export function createPointBuffer(
  lon: number,
  lat: number,
  radiusMeters: number,
  props: Record<string, unknown> = {}
): SimpleGeoJSONFeature {
  const km = radiusMeters / 1000
  const steps = 28
  const dLat = km / 111.32
  const dLon = km / (111.32 * Math.cos((lat * Math.PI) / 180))
  const ring: number[][] = []
  for (let i = 0; i <= steps; i++) {
    const ang = (i / steps) * 2 * Math.PI
    ring.push([lon + dLon * Math.cos(ang), lat + dLat * Math.sin(ang)])
  }
  return {
    type: 'Feature',
    properties: props,
    geometry: { type: 'Polygon', coordinates: [ring] },
  }
}

export function computeGeometryMetrics(feature: SimpleGeoJSONFeature): GeometryMetrics {
  const g = feature.geometry
  if (g.type === 'Point') {
    const [lon, lat] = g.coordinates
    return {
      lat,
      lon,
      areaHa: 0,
      areaM2: 0,
      coordsText: `${lat.toFixed(10)}, ${lon.toFixed(10)}`,
    }
  }

  const rings = g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map((p) => p[0])
  const R = 6378137
  let totalArea = 0
  for (const ring of rings) {
    if (!ring || ring.length < 3) continue
    let sum = 0
    for (let i = 0; i < ring.length - 1; i++) {
      const [lon1, lat1] = ring[i]
      const [lon2, lat2] = ring[i + 1]
      sum +=
        (((lon2 - lon1) * Math.PI) / 180) *
        (2 + Math.sin((lat1 * Math.PI) / 180) + Math.sin((lat2 * Math.PI) / 180))
    }
    totalArea += Math.abs((sum * R * R) / 2)
  }

  const primaryRing = rings[0] || [[0, 0]]
  const n = primaryRing.length > 1 ? primaryRing.length - 1 : primaryRing.length
  let sx = 0
  let sy = 0
  for (let i = 0; i < n; i++) {
    sx += primaryRing[i][0]
    sy += primaryRing[i][1]
  }
  const refPt = feature.properties?._refPoint
  const hasRefPt =
    Array.isArray(refPt) &&
    refPt.length >= 2 &&
    typeof refPt[0] === 'number' &&
    typeof refPt[1] === 'number' &&
    !Number.isNaN(refPt[0]) &&
    !Number.isNaN(refPt[1])

  const lon = hasRefPt ? (refPt[0] as number) : sx / (n || 1)
  const lat = hasRefPt ? (refPt[1] as number) : sy / (n || 1)

  return {
    lat,
    lon,
    areaM2: totalArea,
    areaHa: totalArea / 10000,
    coordsText: `${lat.toFixed(10)}, ${lon.toFixed(10)}`,
  }
}

export function extractFeatureAddress(props: Record<string, unknown> | undefined): string {
  if (!props) return ''
  const preferredKeys = ['endereço', 'endereco', 'address', 'logradouro', 'local', 'name', 'nome', 'titulo', 'descrição', 'descricao']
  const entries = Object.entries(props)
  for (const pk of preferredKeys) {
    const hit = entries.find(([k, v]) => k.trim().toLowerCase() === pk && v !== null && v !== undefined && String(v).trim() !== '')
    if (hit) return String(hit[1]).trim()
  }
  return ''
}

export function parseKMLText(kmlText: string): SimpleGeoJSONFeature[] {
  const parser = new DOMParser()
  const xml = parser.parseFromString(kmlText, 'text/xml')
  const placemarks = Array.from(xml.getElementsByTagName('Placemark'))
  const features: SimpleGeoJSONFeature[] = []

  placemarks.forEach((pm, idx) => {
    const props: Record<string, unknown> = {}
    const nameEl = pm.getElementsByTagName('name')[0]
    if (nameEl?.textContent?.trim()) props.name = nameEl.textContent.trim()

    // Extract QGIS/Google Earth <SimpleData name="..."> and <Data name="..."><value>
    Array.from(pm.getElementsByTagName('SimpleData')).forEach((sd) => {
      const k = sd.getAttribute('name')
      if (k && sd.textContent?.trim()) props[k.trim()] = sd.textContent.trim()
    })
    Array.from(pm.getElementsByTagName('Data')).forEach((d) => {
      const k = d.getAttribute('name')
      const v = d.getElementsByTagName('value')[0]?.textContent?.trim()
      if (k && v) props[k.trim()] = v
    })

    if (!props.name) {
      props.name = extractFeatureAddress(props) || `Feição KML ${idx + 1}`
    }

    const polys = Array.from(pm.getElementsByTagName('Polygon'))
    const pts = Array.from(pm.getElementsByTagName('Point'))

    if (polys.length > 0) {
      // If MultiGeometry inside the same Placemark also has a <Point>, preserve it as _refPoint!
      if (pts.length > 0 && !props._refPoint) {
        const ptCoordsEl = pts[0].getElementsByTagName('coordinates')[0]
        if (ptCoordsEl?.textContent) {
          const [plon, plat] = ptCoordsEl.textContent.trim().split(',').map(Number)
          if (!Number.isNaN(plon) && !Number.isNaN(plat)) {
            props._refPoint = [plon, plat]
          }
        }
      }
      polys.forEach((polyEl) => {
        const coordsEl = polyEl.getElementsByTagName('coordinates')[0]
        if (coordsEl?.textContent) {
          const ring = coordsEl.textContent
            .trim()
            .split(/\s+/)
            .map((s) => {
              const [lon, lat] = s.split(',').map(Number)
              return [lon, lat]
            })
            .filter((p) => !Number.isNaN(p[0]) && !Number.isNaN(p[1]))
          if (ring.length >= 3) {
            const first = ring[0]
            const last = ring[ring.length - 1]
            if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first])
            features.push({
              type: 'Feature',
              properties: { ...props },
              geometry: { type: 'Polygon', coordinates: [ring] },
            })
          }
        }
      })
    } else if (pts.length > 0) {
      pts.forEach((ptEl) => {
        const coordsEl = ptEl.getElementsByTagName('coordinates')[0]
        if (coordsEl?.textContent) {
          const [lon, lat] = coordsEl.textContent.trim().split(',').map(Number)
          if (!Number.isNaN(lon) && !Number.isNaN(lat)) {
            features.push({
              type: 'Feature',
              properties: { ...props },
              geometry: { type: 'Point', coordinates: [lon, lat] },
            })
          }
        }
      })
    }
  })

  return features
}

function normalizeGeoJSONFeature(f: any, sourceName: string, out: Array<{ feature: SimpleGeoJSONFeature; sourceName: string }>) {
  if (!f?.geometry) return
  const props = (f.properties || {}) as Record<string, unknown>
  const gType = f.geometry.type
  if (gType === 'Point' || gType === 'Polygon' || gType === 'MultiPolygon') {
    out.push({ feature: { type: 'Feature', properties: props, geometry: f.geometry }, sourceName })
  } else if (gType === 'MultiPoint' && Array.isArray(f.geometry.coordinates)) {
    f.geometry.coordinates.forEach((coord: [number, number], idx: number) => {
      out.push({
        feature: {
          type: 'Feature',
          properties: { ...props, name: extractFeatureAddress(props) || `Ponto ${idx + 1}` },
          geometry: { type: 'Point', coordinates: coord },
        },
        sourceName,
      })
    })
  }
}

export async function parseUploadedGeoFiles(
  fileList: FileList | File[]
): Promise<Array<{ feature: SimpleGeoJSONFeature; sourceName: string }>> {
  const parsed: Array<{ feature: SimpleGeoJSONFeature; sourceName: string }> = []
  const files = Array.from(fileList)

  for (const file of files) {
    const ext = file.name.split('.').pop()?.toLowerCase() || ''
    if (ext === 'geojson' || ext === 'json') {
      const raw = JSON.parse(await file.text())
      const list = raw.type === 'FeatureCollection' ? raw.features : [raw]
      for (const f of list) normalizeGeoJSONFeature(f, file.name, parsed)
    } else if (ext === 'kml') {
      const feats = parseKMLText(await file.text())
      feats.forEach((feature) => parsed.push({ feature, sourceName: file.name }))
    } else if (ext === 'kmz') {
      const zip = await JSZip.loadAsync(await file.arrayBuffer())
      for (const name of Object.keys(zip.files)) {
        if (name.toLowerCase().endsWith('.kml')) {
          const feats = parseKMLText(await zip.files[name].async('text'))
          feats.forEach((feature) => parsed.push({ feature, sourceName: file.name }))
        }
      }
    } else if (ext === 'zip') {
      const shpParser = await loadBrowserShp()
      const geojson = await shpParser(await file.arrayBuffer())
      const collections = Array.isArray(geojson) ? geojson : [geojson]
      for (const col of collections) {
        for (const f of col.features || []) normalizeGeoJSONFeature(f, file.name, parsed)
      }
    }
  }

  return deduplicateOverlappingPointsAndPolygons(parsed)
}

function pointInGeoRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1]
    const xj = ring[j][0], yj = ring[j][1]
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function distPointToRingDeg(lon: number, lat: number, ring: number[][]): number {
  let minD = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const lenSq = dx * dx + dy * dy
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((lon - a[0]) * dx + (lat - a[1]) * dy) / lenSq)) : 0
    const d = Math.hypot(lon - (a[0] + t * dx), lat - (a[1] + t * dy))
    if (d < minD) minD = d
  }
  return minD
}

function pointOverlapsPolygonFeature(lon: number, lat: number, polyFeat: SimpleGeoJSONFeature): boolean {
  const g = polyFeat.geometry
  const rings =
    g.type === 'Polygon'
      ? [g.coordinates[0]]
      : g.type === 'MultiPolygon'
      ? g.coordinates.map((p) => p[0])
      : []
  for (const ring of rings) {
    if (!ring || ring.length < 3) continue
    if (pointInGeoRing(lon, lat, ring)) return true
    // Also match points placed right on the polygon boundary (~20m tolerance)
    if (distPointToRingDeg(lon, lat, ring) <= 0.00035) return true
  }
  return false
}

/**
 * Pairs overlapping Point + Polygon features (from KML, KMZ, GeoJSON, or SHP) into a SINGLE UGM item:
 * - Keeps the Polygon as the primary geometry (for spatial interference & croqui area)
 * - Preserves the overlapping Point as `properties._refPoint` (for exact process reference coordinates & map pin)
 * - Keeps standalone Points (not overlapping any polygon) as independent Point UGM items.
 */
export function deduplicateOverlappingPointsAndPolygons(
  items: Array<{ feature: SimpleGeoJSONFeature; sourceName: string }>
): Array<{ feature: SimpleGeoJSONFeature; sourceName: string }> {
  const polyIndices: number[] = []
  items.forEach((it, idx) => {
    if (it.feature.geometry.type === 'Polygon' || it.feature.geometry.type === 'MultiPolygon') {
      polyIndices.push(idx)
    }
  })

  if (polyIndices.length === 0) return items

  // Clone polygon entries so we can safely attach _refPoint & metadata
  const cloned = items.map((it) => ({
    ...it,
    feature: {
      ...it.feature,
      properties: { ...(it.feature.properties || {}) },
    },
  }))

  const consumedPointIndices = new Set<number>()

  for (let i = 0; i < cloned.length; i++) {
    const ptItem = cloned[i]
    if (ptItem.feature.geometry.type !== 'Point') continue
    const [lon, lat] = ptItem.feature.geometry.coordinates

    const matchPolyIdx = polyIndices.find((pIdx) =>
      pointOverlapsPolygonFeature(lon, lat, cloned[pIdx].feature)
    )
    if (matchPolyIdx === undefined) continue

    const targetPoly = cloned[matchPolyIdx].feature
    const ptProps = ptItem.feature.properties || {}
    const polyProps = targetPoly.properties || {}

    // Attach exact reference point coordinates to the polygon
    if (!targetPoly.properties._refPoint) {
      targetPoly.properties._refPoint = [lon, lat]
    }

    // Merge missing metadata from the point (and prefer descriptive address if polygon only has generic "AREA 1")
    const polyAddr = extractFeatureAddress(polyProps)
    const ptAddr = extractFeatureAddress(ptProps)
    for (const [k, v] of Object.entries(ptProps)) {
      if (polyProps[k] === undefined || polyProps[k] === null || String(polyProps[k]).trim() === '') {
        polyProps[k] = v
      }
    }
    if (ptAddr && (!polyAddr || /^area\s*\d*$/i.test(polyAddr.trim()) || /^pol[ií]gono/i.test(polyAddr.trim()))) {
      polyProps.endereco = ptAddr
    }

    consumedPointIndices.add(i)
  }

  const afterPointMerge = cloned.filter((_, idx) => !consumedPointIndices.has(idx))

  // Also deduplicate identical geometries (e.g. same KML/polygon/point uploaded twice)
  const unique: typeof afterPointMerge = []
  const seenCenters: Array<{ lon: number; lat: number; isPoly: boolean }> = []
  for (const item of afterPointMerge) {
    const m = computeGeometryMetrics(item.feature)
    const isPoly = item.feature.geometry.type !== 'Point'
    const dup = seenCenters.some(
      (s) => s.isPoly === isPoly && Math.hypot(s.lon - m.lon, s.lat - m.lat) < 0.00009
    )
    if (!dup) {
      seenCenters.push({ lon: m.lon, lat: m.lat, isPoly })
      unique.push(item)
    }
  }
  return unique
}
