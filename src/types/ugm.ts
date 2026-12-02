export type InterferenceGroup = 'fundiaria' | 'urbanistica' | 'ambiental' | 'outras'

export interface PortalSettings {
  portalUrl: string
  webMapId: string
  oauthClientId: string
  printServiceUrl: string
  layoutName: string
}

export interface SimpleGeoJSONFeature {
  type: 'Feature'
  properties: Record<string, unknown>
  geometry:
    | { type: 'Point'; coordinates: [number, number] }
    | { type: 'Polygon'; coordinates: number[][][] }
    | { type: 'MultiPolygon'; coordinates: number[][][][] }
}

export interface GeometryMetrics {
  lat: number
  lon: number
  areaHa: number
  areaM2: number
  coordsText: string
}

export interface InterferenceResult {
  id: string
  layerId: string
  group: InterferenceGroup
  layerName: string
  findingText: string
  detailText: string
  featureCount: number
  source: string
  selected: boolean
  mapImageDataUrl: string
}

export interface OccupancyRow {
  year: number
  added: number
  removed: number
  total: number
}

export interface HistoricalImage {
  year: string
  dataUrl: string
  label: string
}

export interface UgmQueueItem {
  id: string
  ugmNumber: string
  ugmYear: string
  date: string
  seiProcess: string
  address: string
  sourceName: string
  feature: SimpleGeoJSONFeature
  metrics: GeometryMetrics
  author: string
  role: string
  reg: string
  introText: string
  conclusionText: string
  analyzed: boolean
  interferences: InterferenceResult[]
  situationMapDataUrl: string
  occupancy: OccupancyRow[]
  histImages: HistoricalImage[]
}
