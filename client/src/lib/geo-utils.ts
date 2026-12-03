import JSZip from 'jszip'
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
import type { GeometryMetrics, SimpleGeoJSONFeature } from '@/types/ugm'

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

export function createPointBuffer(lon: number, lat: number, radiusMeters: number, props: Record<string, unknown> = {}): SimpleGeoJSONFeature {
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
        ((lon2 - lon1) * Math.PI) / 180 *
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
  const lon = sx / (n || 1)
  const lat = sy / (n || 1)

  return {
    lat,
    lon,
    areaM2: totalArea,
    areaHa: totalArea / 10000,
    coordsText: `${lat.toFixed(10)}, ${lon.toFixed(10)}`,
  }
}

export function parseKMLText(kmlText: string): SimpleGeoJSONFeature[] {
  const parser = new DOMParser()
  const xml = parser.parseFromString(kmlText, 'text/xml')
  const placemarks = Array.from(xml.getElementsByTagName('Placemark'))
  const features: SimpleGeoJSONFeature[] = []

  placemarks.forEach((pm, idx) => {
    const nameEl = pm.getElementsByTagName('name')[0]
    const name = nameEl?.textContent?.trim() || `Feição KML ${idx + 1}`
    const polyEl = pm.getElementsByTagName('Polygon')[0]
    const ptEl = pm.getElementsByTagName('Point')[0]

    if (polyEl) {
      const coordsEl = polyEl.getElementsByTagName('coordinates')[0]
      if (coordsEl?.textContent) {
        const pts = coordsEl.textContent
          .trim()
          .split(/\s+/)
          .map((s) => {
            const [lon, lat] = s.split(',').map(Number)
            return [lon, lat]
          })
          .filter((p) => !Number.isNaN(p[0]) && !Number.isNaN(p[1]))
        if (pts.length >= 3) {
          const first = pts[0]
          const last = pts[pts.length - 1]
          if (first[0] !== last[0] || first[1] !== last[1]) pts.push([...first])
          features.push({
            type: 'Feature',
            properties: { name },
            geometry: { type: 'Polygon', coordinates: [pts] },
          })
        }
      }
    } else if (ptEl) {
      const coordsEl = ptEl.getElementsByTagName('coordinates')[0]
      if (coordsEl?.textContent) {
        const [lon, lat] = coordsEl.textContent.trim().split(',').map(Number)
        if (!Number.isNaN(lon) && !Number.isNaN(lat)) {
          features.push({
            type: 'Feature',
            properties: { name },
            geometry: { type: 'Point', coordinates: [lon, lat] },
          })
        }
      }
    }
  })

  return features
}

export async function parseUploadedGeoFiles(fileList: FileList | File[]): Promise<Array<{ feature: SimpleGeoJSONFeature; sourceName: string }>> {
  const parsed: Array<{ feature: SimpleGeoJSONFeature; sourceName: string }> = []
  const files = Array.from(fileList)

  for (const file of files) {
    const ext = file.name.split('.').pop()?.toLowerCase() || ''
    if (ext === 'geojson' || ext === 'json') {
      const raw = JSON.parse(await file.text())
      const list = raw.type === 'FeatureCollection' ? raw.features : [raw]
      for (const f of list) {
        if (f?.geometry && ['Point', 'Polygon', 'MultiPolygon'].includes(f.geometry.type)) {
          parsed.push({ feature: f as SimpleGeoJSONFeature, sourceName: file.name })
        }
      }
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
        for (const f of col.features || []) {
          if (f?.geometry && ['Point', 'Polygon', 'MultiPolygon'].includes(f.geometry.type)) {
            parsed.push({ feature: f as unknown as SimpleGeoJSONFeature, sourceName: file.name })
          }
        }
      }
    }
  }

  return parsed
}
