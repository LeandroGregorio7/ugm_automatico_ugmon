export type InterferenceGroup = 'fundiaria' | 'urbanistica' | 'ambiental' | 'outras'

export const GROUP_ORDER: Record<InterferenceGroup, number> = {
  fundiaria: 1,
  urbanistica: 2,
  ambiental: 3,
  outras: 4,
}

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
  attributes?: Array<{ key: string; value: string }>
  legendColor?: string
  legendOutlineColor?: string
  legendLabel?: string
  legendItems?: Array<{ color: string; outlineColor: string; label: string; isMatched?: boolean }>
  isJudicial?: boolean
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

export interface ManualAnnotationShape {
  id: string
  tool: 'point' | 'line' | 'rect' | 'circle' | 'polygon' | 'freehand' | 'text'
  color: string
  lineWidth: number
  points: Array<{ x: number; y: number }>
  category: string
  countsAsBuilding: boolean
  labelText?: string
}

export interface HistoricalImage {
  year: string
  dataUrl: string
  fullDataUrl?: string
  cropViewport?: { x: number; y: number; w: number; h: number }
  annotatedDataUrl?: string
  detectedCount?: number
  cleanBgDataUrl?: string
  autoBoxes?: Array<{ x: number; y: number; w: number; h: number; confidence: number; polygon?: Array<{ x: number; y: number }> }>
  manualShapes?: ManualAnnotationShape[]
  deletedShapeIds?: string[]
  footerNote?: string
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
  overviewMapDataUrl?: string
  occupancy: OccupancyRow[]
  histImages: HistoricalImage[]
}

export function sortInterferencesOfficial(list: InterferenceResult[]): InterferenceResult[] {
  return [...list].sort((a, b) => {
    const ga = GROUP_ORDER[a.group] ?? 99
    const gb = GROUP_ORDER[b.group] ?? 99
    if (ga !== gb) return ga - gb
    return a.layerName.localeCompare(b.layerName, 'pt-BR')
  })
}
