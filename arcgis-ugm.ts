import Graphic from '@arcgis/core/Graphic'
import WebMap from '@arcgis/core/WebMap'
import Portal from '@arcgis/core/portal/Portal'
import MapView from '@arcgis/core/views/MapView'
import FeatureLayer from '@arcgis/core/layers/FeatureLayer'
import GroupLayer from '@arcgis/core/layers/GroupLayer'
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer'
import type Layer from '@arcgis/core/layers/Layer'
import Point from '@arcgis/core/geometry/Point'
import Polygon from '@arcgis/core/geometry/Polygon'
import * as webMercatorUtils from '@arcgis/core/geometry/support/webMercatorUtils'
import SimpleFillSymbol from '@arcgis/core/symbols/SimpleFillSymbol'
import SimpleLineSymbol from '@arcgis/core/symbols/SimpleLineSymbol'
import SimpleMarkerSymbol from '@arcgis/core/symbols/SimpleMarkerSymbol'
import SketchViewModel from '@arcgis/core/widgets/Sketch/SketchViewModel'
import ScaleBar from '@arcgis/core/widgets/ScaleBar'
import Expand from '@arcgis/core/widgets/Expand'
import LayerList from '@arcgis/core/widgets/LayerList'
import Legend from '@arcgis/core/widgets/Legend'
import PrintTemplate from '@arcgis/core/rest/support/PrintTemplate'
import PrintParameters from '@arcgis/core/rest/support/PrintParameters'
import * as print from '@arcgis/core/rest/print'
import OAuthInfo from '@arcgis/core/identity/OAuthInfo'
import esriId from '@arcgis/core/identity/IdentityManager'
import * as reactiveUtils from '@arcgis/core/core/reactiveUtils'
import type {
  InterferenceGroup,
  InterferenceResult,
  PortalSettings,
  SimpleGeoJSONFeature,
  UgmQueueItem,
} from '@/types/ugm'
import { uid } from './geo-utils'

export const DEFAULT_PORTAL_SETTINGS: PortalSettings = {
  portalUrl: 'https://monitora.dflegal.df.gov.br/portal',
  webMapId: 'c69b4e4458c94c8193210e7aa97d24a4',
  oauthClientId: 'jfk16YwsZbW4Cp98',
  printServiceUrl:
    'https://monitora.dflegal.df.gov.br/server/rest/services/DF_Legal_Printer_Service_V5/GPServer/Export%20Web%20Map',
  layoutName: 'layout_a4_paisagem',
}

export interface DiscoveredOperationalLayer {
  id: string
  title: string
  group: InterferenceGroup
  groupTitle: string
  layer: FeatureLayer
  parents: Layer[]
}

export interface UgmMapRuntime {
  view: MapView
  webMap: WebMap
  aoiLayer: GraphicsLayer
  sketch: SketchViewModel
  operationalLayers: DiscoveredOperationalLayer[]
  destroy: () => void
}

export async function ensurePortalCredential(portalUrl: string, clientId: string) {
  const cleanPortalUrl = portalUrl.replace(/\/$/, '')
  const oauthInfo = new OAuthInfo({
    appId: clientId,
    portalUrl: cleanPortalUrl,
    flowType: 'authorization-code',
    popup: false,
  })
  esriId.registerOAuthInfos([oauthInfo])
  return esriId.getCredential(`${cleanPortalUrl}/sharing`, { oAuthPopupConfirmation: false })
}

export function classifyLayerGroup(title: string, parentTitle = ''): InterferenceGroup {
  const text = `${parentTitle} ${title}`.toLowerCase()
  if (
    text.includes('ambient') ||
    text.includes('apa') ||
    text.includes('app') ||
    text.includes('sisdia') ||
    text.includes('sema') ||
    text.includes('ibram') ||
    text.includes('conserv') ||
    text.includes('parque') ||
    text.includes('hidro') ||
    text.includes('nascente') ||
    text.includes('curso')
  ) {
    return 'ambiental'
  }
  if (
    text.includes('fundi') ||
    text.includes('terracap') ||
    text.includes('incra') ||
    text.includes('sigef') ||
    text.includes('etr') ||
    text.includes('judicial') ||
    text.includes('gleba') ||
    text.includes('patrim')
  ) {
    return 'fundiaria'
  }
  if (
    text.includes('urban') ||
    text.includes('pdot') ||
    text.includes('zoneamento') ||
    text.includes('etu') ||
    text.includes('aris') ||
    text.includes('arine') ||
    text.includes('lote') ||
    text.includes('diur') ||
    text.includes('parcelamento') ||
    text.includes('imóveis') ||
    text.includes('ra ') ||
    text.includes('região administrativa')
  ) {
    return 'urbanistica'
  }
  return 'outras'
}

function collectQueryableLayers(
  layers: __esri.Collection<Layer>,
  parents: Layer[] = [],
  out: DiscoveredOperationalLayer[] = []
): DiscoveredOperationalLayer[] {
  layers.forEach((layer) => {
    if (layer.type === 'group') {
      const grp = layer as GroupLayer
      collectQueryableLayers(grp.layers, [...parents, grp], out)
    } else if (layer.type === 'feature') {
      const fl = layer as FeatureLayer
      const parentTitle = parents.map((p) => p.title || '').join(' / ')
      out.push({
        id: fl.id || uid('lyr'),
        title: fl.title || 'Camada sem título',
        group: classifyLayerGroup(fl.title || '', parentTitle),
        groupTitle: parentTitle || 'Camadas Operacionais',
        layer: fl,
        parents,
      })
    }
  })
  return out
}

export function geojsonToArcGISGeometry(feature: SimpleGeoJSONFeature): Point | Polygon {
  const g = feature.geometry
  if (g.type === 'Point') {
    return new Point({
      longitude: g.coordinates[0],
      latitude: g.coordinates[1],
      spatialReference: { wkid: 4326 },
    })
  }
  const rings =
    g.type === 'Polygon'
      ? g.coordinates
      : g.coordinates.flatMap((poly) => poly)
  return new Polygon({
    rings,
    spatialReference: { wkid: 4326 },
  })
}

export function arcGISGeometryToGeoJSON(geometry: __esri.Geometry, name = 'Desenho em Tela'): SimpleGeoJSONFeature | null {
  const wgs84 =
    geometry.spatialReference?.isWebMercator
      ? webMercatorUtils.webMercatorToGeographic(geometry)
      : geometry

  if (wgs84.type === 'point') {
    const pt = wgs84 as Point
    return {
      type: 'Feature',
      properties: { name },
      geometry: { type: 'Point', coordinates: [pt.longitude ?? pt.x, pt.latitude ?? pt.y] },
    }
  }
  if (wgs84.type === 'polygon') {
    const poly = wgs84 as Polygon
    return {
      type: 'Feature',
      properties: { name },
      geometry: { type: 'Polygon', coordinates: poly.rings },
    }
  }
  return null
}

const AOI_POLY_SYMBOL = new SimpleFillSymbol({
  color: [220, 38, 38, 0.14],
  outline: new SimpleLineSymbol({ color: [220, 38, 38, 1], width: 2.6 }),
})

const AOI_POINT_SYMBOL = new SimpleMarkerSymbol({
  style: 'circle',
  color: [220, 38, 38, 0.85],
  size: 11,
  outline: new SimpleLineSymbol({ color: [255, 255, 255, 1], width: 2 }),
})

export async function createUgmMapRuntime(
  container: HTMLDivElement,
  settings: PortalSettings,
  onDrawComplete: (feature: SimpleGeoJSONFeature) => void
): Promise<UgmMapRuntime> {
  await ensurePortalCredential(settings.portalUrl, settings.oauthClientId)

  const portal = new Portal({
    url: settings.portalUrl.replace(/\/$/, ''),
    authMode: 'immediate',
  })

  const webMap = new WebMap({
    portalItem: {
      id: settings.webMapId,
      portal,
    },
  })

  await webMap.load()

  const aoiLayer = new GraphicsLayer({
    id: 'ugm-aoi-layer',
    title: 'Área de Estudo (UGM)',
    listMode: 'hide',
  })
  webMap.add(aoiLayer)

  const view = new MapView({
    container,
    map: webMap,
    popupEnabled: true,
    constraints: { snapToZoom: false },
  })

  await view.when()

  const scaleBar = new ScaleBar({ view, unit: 'metric' })
  view.ui.add(scaleBar, 'bottom-right')

  const layerList = new LayerList({ view })
  view.ui.add(new Expand({ view, content: layerList, expandTooltip: 'Camadas do WebMap' }), 'top-right')

  const legend = new Legend({ view })
  view.ui.add(new Expand({ view, content: legend, expandTooltip: 'Legenda' }), 'top-right')

  const sketch = new SketchViewModel({
    view,
    layer: aoiLayer,
    polygonSymbol: AOI_POLY_SYMBOL,
    pointSymbol: AOI_POINT_SYMBOL,
    defaultCreateOptions: { hasZ: false },
  })

  sketch.on('create', (event) => {
    if (event.state === 'complete' && event.graphic?.geometry) {
      const geo = arcGISGeometryToGeoJSON(event.graphic.geometry, 'Desenho no WebMap')
      if (geo) onDrawComplete(geo)
    }
  })

  const operationalLayers = collectQueryableLayers(webMap.layers)

  return {
    view,
    webMap,
    aoiLayer,
    sketch,
    operationalLayers,
    destroy: () => {
      sketch.destroy()
      view.destroy()
    },
  }
}

export async function showFeatureOnArcGISView(runtime: UgmMapRuntime, feature: SimpleGeoJSONFeature | null) {
  runtime.aoiLayer.removeAll()
  if (!feature) return
  const geom = geojsonToArcGISGeometry(feature)
  const graphic = new Graphic({
    geometry: geom,
    symbol: geom.type === 'point' ? AOI_POINT_SYMBOL : AOI_POLY_SYMBOL,
  })
  runtime.aoiLayer.add(graphic)
  try {
    if (geom.type === 'point') {
      await runtime.view.goTo({ target: geom, zoom: 17 }, { animate: true, duration: 400 })
    } else if (geom.extent) {
      await runtime.view.goTo(geom.extent.expand(1.6), { animate: true, duration: 400 })
    }
  } catch {
    // ignore animation abort
  }
}

function summarizeAttributes(attrs: Record<string, unknown>, layerTitle: string): { finding: string; detail: string } {
  const skip = [
    'objectid', 'fid', 'gid', 'id', 'globalid', 'shape',
    'st_area', 'st_length', 'shape_length', 'shape_area',
    'area_calculada', 'area_max', 'pu_tipo',
  ]
  const preferred = [
    'zona', 'subzona', 'legenda_padrao', 'sit_fundiaria',
    'fazenda', 'nome', 'macrozona', 'pu_projeto',
    'pu_end_cart', 'sigla', 'descricao',
  ]

  const entries = Object.entries(attrs).filter(
    ([k, v]) =>
      v !== null &&
      v !== undefined &&
      String(v).trim() !== '' &&
      !skip.includes(k.toLowerCase()) &&
      !skip.some((s) => s.length > 3 && k.toLowerCase().includes(s))
  )

  const best = preferred
    .map((p) => entries.find(([k]) => k.toLowerCase() === p || k.toLowerCase().includes(p)))
    .filter((x): x is [string, unknown] => Boolean(x))
    .slice(0, 2)
    .map(([, v]) => String(v).trim())

  const label = best.length > 0 ? best.join(' — ') : entries[0]?.[1] ? String(entries[0][1]).trim() : ''
  const finding = label ? `Incide em ${layerTitle}: ${label}` : `Incide em ${layerTitle}`
  const detail = entries
    .slice(0, 5)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(' | ')
  return { finding, detail }
}

export async function runSpatialInterference(
  runtime: UgmMapRuntime,
  feature: SimpleGeoJSONFeature
): Promise<InterferenceResult[]> {
  const geom = geojsonToArcGISGeometry(feature)
  const results: InterferenceResult[] = []

  const tasks = runtime.operationalLayers.map(async (item) => {
    try {
      await item.layer.load()
      const query = item.layer.createQuery()
      query.geometry = geom
      query.spatialRelationship = 'intersects'
      query.outFields = ['*']
      query.returnGeometry = false
      const res = await item.layer.queryFeatures(query)
      if (res.features.length > 0) {
        const firstAttrs = (res.features[0].attributes || {}) as Record<string, unknown>
        const { finding, detail } = summarizeAttributes(firstAttrs, item.title)
        results.push({
          id: uid('inf'),
          layerId: item.id,
          group: item.group,
          layerName: item.title,
          findingText: finding,
          detailText: detail || `${res.features.length} registro(s) intersectado(s)`,
          featureCount: res.features.length,
          source: `ArcGIS Enterprise DF Legal — ${item.groupTitle}`,
          selected: true,
          mapImageDataUrl: '',
        })
      }
    } catch (err) {
      console.warn(`Falha ao consultar camada "${item.title}":`, err)
    }
  })

  await Promise.all(tasks)
  return results
}

async function waitForViewIdle(view: MapView, timeoutMs = 4500) {
  try {
    await Promise.race([
      reactiveUtils.whenOnce(() => !view.updating),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ])
  } catch {
    // fallback timeout
  }
  await new Promise((resolve) => setTimeout(resolve, 250))
}

export async function captureNativeLayerMaps(
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  onProgress?: (msg: string) => void
): Promise<{ situationMapDataUrl: string; layerImages: Record<string, string> }> {
  const { view, operationalLayers } = runtime
  const savedVisibility = new Map<Layer, boolean>()

  const remember = (layer: Layer) => {
    if (!savedVisibility.has(layer)) savedVisibility.set(layer, layer.visible)
  }

  operationalLayers.forEach((op) => {
    remember(op.layer)
    op.parents.forEach(remember)
  })

  try {
    await showFeatureOnArcGISView(runtime, item.feature)

    operationalLayers.forEach((op) => {
      op.layer.visible = false
    })
    onProgress?.(`Capturando Mapa 1 (Situação) — UGM ${item.ugmNumber}/${item.ugmYear}...`)
    await waitForViewIdle(view)
    const sitShot = await view.takeScreenshot({ format: 'jpg', quality: 92, width: 1280, height: 780 })

    const layerImages: Record<string, string> = {}
    const selected = item.interferences.filter((i) => i.selected)

    for (let idx = 0; idx < selected.length; idx++) {
      const inf = selected[idx]
      const target = operationalLayers.find((op) => op.id === inf.layerId)
      if (!target) continue

      operationalLayers.forEach((op) => {
        op.layer.visible = false
      })
      target.parents.forEach((p) => {
        p.visible = true
      })
      target.layer.visible = true

      onProgress?.(`Capturando Mapa ${idx + 2}/${selected.length + 1}: ${inf.layerName}...`)
      await waitForViewIdle(view)
      const shot = await view.takeScreenshot({ format: 'jpg', quality: 90, width: 1280, height: 780 })
      layerImages[inf.id] = shot.dataUrl
    }

    return {
      situationMapDataUrl: sitShot.dataUrl,
      layerImages,
    }
  } finally {
    savedVisibility.forEach((vis, layer) => {
      layer.visible = vis
    })
  }
}

export async function exportEnterprisePrintPdf(runtime: UgmMapRuntime, settings: PortalSettings, title: string): Promise<string> {
  const tryLayout = async (layout: string) => {
    const template = new PrintTemplate({
      format: 'pdf',
      layout: layout as PrintTemplate['layout'],
      layoutOptions: {
        titleText: title,
        authorText: 'DF Legal — UGMON',
      },
    })
    const params = new PrintParameters({
      view: runtime.view,
      template,
    })
    const result = await print.execute(settings.printServiceUrl, params)
    return result.url
  }
  try {
    return await tryLayout(settings.layoutName || 'layout_a4_paisagem')
  } catch {
    return await tryLayout('map-only')
  }
}
