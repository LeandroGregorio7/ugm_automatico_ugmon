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
import TextSymbol from '@arcgis/core/symbols/TextSymbol'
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
import {
  sortInterferencesOfficial,
  type InterferenceGroup,
  type InterferenceResult,
  type PortalSettings,
  type SimpleGeoJSONFeature,
  type UgmQueueItem,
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
    text.includes('arie') ||
    text.includes('sisdia') ||
    text.includes('sema') ||
    text.includes('ibram') ||
    text.includes('conserv') ||
    text.includes('parque') ||
    text.includes('hidro') ||
    text.includes('nascente') ||
    text.includes('curso') ||
    text.includes('revis') ||
    text.includes('ecológ') ||
    text.includes('ecolog')
  ) {
    return 'ambiental'
  }
  if (
    text.includes('fundi') ||
    text.includes('terracap') ||
    text.includes('terrageo') ||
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
    text.includes('geoportal') ||
    text.includes('seduh') ||
    text.includes('zoneamento') ||
    text.includes('etu') ||
    text.includes('aris') ||
    text.includes('arine') ||
    text.includes('lote') ||
    text.includes('diur') ||
    text.includes('luos') ||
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
    g.type === 'Polygon' ? g.coordinates : g.coordinates.flatMap((poly) => poly)
  return new Polygon({
    rings,
    spatialReference: { wkid: 4326 },
  })
}

export function arcGISGeometryToGeoJSON(
  geometry: __esri.Geometry,
  name = 'Desenho em Tela'
): SimpleGeoJSONFeature | null {
  const wgs84 = geometry.spatialReference?.isWebMercator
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

const QUEUE_POLY_SYMBOL = new SimpleFillSymbol({
  color: [245, 158, 11, 0.16],
  outline: new SimpleLineSymbol({ color: [217, 119, 6, 1], width: 2 }),
})

const QUEUE_POINT_SYMBOL = new SimpleMarkerSymbol({
  style: 'circle',
  color: [245, 158, 11, 0.92],
  size: 10,
  outline: new SimpleLineSymbol({ color: [255, 255, 255, 1], width: 1.8 }),
})

export async function showFeatureOnArcGISView(
  runtime: UgmMapRuntime,
  feature: SimpleGeoJSONFeature | null
) {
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
      await runtime.view.goTo({ target: geom, zoom: 17 }, { animate: false })
    } else if (geom.extent) {
      await runtime.view.goTo(geom.extent.expand(1.6), { animate: false })
    }
  } catch {
    // ignore animation abort
  }
}

/**
 * Renders ALL items in the queue on the ArcGIS MapView simultaneously
 * (active item in red, remaining items in amber + UGM number labels).
 */
export async function showQueueOnArcGISView(
  runtime: UgmMapRuntime,
  queue: UgmQueueItem[],
  activeId: string | null,
  fitAll = false
) {
  runtime.aoiLayer.removeAll()
  if (queue.length === 0) return

  const allGeoms: Array<Point | Polygon> = []
  let activeGeom: Point | Polygon | null = null

  for (const item of queue) {
    const isActive = item.id === activeId
    const geom = geojsonToArcGISGeometry(item.feature)
    allGeoms.push(geom)
    if (isActive) activeGeom = geom

    const sym =
      geom.type === 'point'
        ? isActive
          ? AOI_POINT_SYMBOL
          : QUEUE_POINT_SYMBOL
        : isActive
        ? AOI_POLY_SYMBOL
        : QUEUE_POLY_SYMBOL

    runtime.aoiLayer.add(
      new Graphic({
        geometry: geom,
        symbol: sym,
      })
    )

    // Small UGM badge label above each point/polygon centroid
    const labelPt = new Point({
      longitude: item.metrics.lon,
      latitude: item.metrics.lat,
      spatialReference: { wkid: 4326 },
    })
    runtime.aoiLayer.add(
      new Graphic({
        geometry: labelPt,
        symbol: new TextSymbol({
          text: `UGM ${item.ugmNumber}`,
          color: isActive ? '#FFFFFF' : '#0F172A',
          haloColor: isActive ? '#DC2626' : '#FEF3C7',
          haloSize: 2,
          yoffset: 13,
          font: { size: 9.5, weight: 'bold', family: 'Arial' },
        }),
      })
    )
  }

  try {
    if (fitAll || !activeGeom) {
      await runtime.view.goTo(allGeoms, { animate: true, duration: 400 })
    } else if (activeGeom.type === 'point') {
      await runtime.view.goTo({ target: activeGeom, zoom: 17 }, { animate: true, duration: 350 })
    } else if (activeGeom.extent) {
      await runtime.view.goTo(activeGeom.extent.expand(1.6), { animate: true, duration: 350 })
    }
  } catch {
    // ignore animation abort
  }
}

/**
 * Extracts the exact class color and legend label from the FeatureLayer's real ArcGIS Renderer
 * matching the intersected feature's attributes.
 */
function resolveLegendFromRenderer(
  layer: FeatureLayer,
  attrs: Record<string, unknown>
): { legendColor: string; legendLabel: string } {
  const renderer = layer.renderer as unknown as Record<string, any> | null | undefined
  const colorToCss = (c: any): string => {
    if (!c) return '#0079C1'
    if (typeof c.toCss === 'function') return c.toCss(true)
    if (Array.isArray(c) && c.length >= 3) {
      const a = c.length >= 4 ? (c[3] > 1 ? c[3] / 255 : c[3]) : 0.85
      return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`
    }
    return '#0079C1'
  }

  if (!renderer) return { legendColor: '#0079C1', legendLabel: layer.title || '' }

  if (renderer.type === 'simple' && renderer.symbol) {
    return {
      legendColor: colorToCss(renderer.symbol.color || renderer.symbol.outline?.color),
      legendLabel: renderer.label || layer.title || '',
    }
  }

  if (renderer.type === 'unique-value' && Array.isArray(renderer.uniqueValueInfos)) {
    const field = renderer.field as string | undefined
    const rawVal = field ? attrs[field] : undefined
    const match = renderer.uniqueValueInfos.find(
      (info: any) => String(info.value ?? '').toLowerCase() === String(rawVal ?? '').toLowerCase()
    )
    if (match) {
      return {
        legendColor: colorToCss(match.symbol?.color || match.symbol?.outline?.color),
        legendLabel: match.label || String(match.value || layer.title || ''),
      }
    }
    if (renderer.defaultSymbol) {
      return {
        legendColor: colorToCss(renderer.defaultSymbol.color),
        legendLabel: renderer.defaultLabel || layer.title || '',
      }
    }
  }

  if (renderer.type === 'class-breaks' && Array.isArray(renderer.classBreakInfos)) {
    const field = renderer.field as string | undefined
    const numVal = field ? Number(attrs[field]) : NaN
    const match = renderer.classBreakInfos.find(
      (info: any) => !Number.isNaN(numVal) && numVal >= info.minValue && numVal <= info.maxValue
    )
    if (match) {
      return {
        legendColor: colorToCss(match.symbol?.color),
        legendLabel: match.label || layer.title || '',
      }
    }
  }

  return { legendColor: '#0079C1', legendLabel: layer.title || '' }
}

function summarizeAttributes(
  attrs: Record<string, unknown>,
  layerTitle: string,
  legendLabel: string
): {
  finding: string
  detail: string
  cleanAttributes: Array<{ key: string; value: string }>
} {
  const skip = [
    'objectid', 'fid', 'gid', 'id', 'globalid', 'shape',
    'st_area', 'st_length', 'shape_length', 'shape_area',
    'area_calculada', 'area_max', 'pu_tipo', 'cod_cor_padrao',
  ]
  const preferred = [
    'sit_fundiaria', 'fazenda', 'macrozona', 'zona', 'subzona',
    'legenda_padrao', 'nome', 'pu_projeto', 'pu_end_cart', 'sigla', 'descricao', 'tipo',
  ]

  const entries = Object.entries(attrs).filter(
    ([k, v]) =>
      v !== null &&
      v !== undefined &&
      String(v).trim() !== '' &&
      !skip.includes(k.toLowerCase()) &&
      !skip.some((s) => s.length > 3 && k.toLowerCase().includes(s))
  )

  const bestValues = preferred
    .map((p) => entries.find(([k]) => k.toLowerCase() === p || k.toLowerCase().includes(p)))
    .filter((x): x is [string, unknown] => Boolean(x))
    .slice(0, 2)
    .map(([, v]) => String(v).trim())

  const uniqueBest = Array.from(new Set(bestValues))
  const label =
    uniqueBest.length > 0
      ? uniqueBest.join(' — ')
      : legendLabel && legendLabel !== layerTitle
      ? legendLabel
      : entries[0]?.[1]
      ? String(entries[0][1]).trim()
      : ''

  const finding = label ? `Incide em ${layerTitle}: ${label}` : `Incide em ${layerTitle}`
  const cleanAttributes = entries.slice(0, 6).map(([key, v]) => ({ key, value: String(v).trim() }))
  const detail = cleanAttributes.map((a) => `${a.key}: ${a.value}`).join(' | ')
  return { finding, detail, cleanAttributes }
}

export async function runSpatialInterference(
  runtime: UgmMapRuntime,
  feature: SimpleGeoJSONFeature,
  onLog?: (msg: string) => void
): Promise<InterferenceResult[]> {
  const geom = geojsonToArcGISGeometry(feature)
  const results: InterferenceResult[] = []
  const layers = runtime.operationalLayers
  const concurrency = 8
  let cursor = 0
  let failedLayers = 0

  const queryOneLayer = async (item: DiscoveredOperationalLayer) => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        if (!item.layer.loaded) await item.layer.load()
        const query = item.layer.createQuery()
        query.geometry = geom
        query.spatialRelationship = 'intersects'
        query.outFields = ['*']
        query.returnGeometry = false
        const res = await item.layer.queryFeatures(query)
        if (res.features.length > 0) {
          const firstAttrs = (res.features[0].attributes || {}) as Record<string, unknown>
          const { legendColor, legendLabel } = resolveLegendFromRenderer(item.layer, firstAttrs)
          const { finding, detail, cleanAttributes } = summarizeAttributes(
            firstAttrs,
            item.title,
            legendLabel
          )
          results.push({
            id: uid('inf'),
            layerId: item.id,
            group: item.group,
            layerName: item.title,
            findingText: finding,
            detailText: detail || `${res.features.length} registro(s) intersectado(s)`,
            attributes: cleanAttributes,
            legendColor,
            legendLabel,
            featureCount: res.features.length,
            source: `Monitora-DF / ${item.groupTitle}`,
            selected: !item.title.toLowerCase().includes('regiões administrativas') && !item.title.toLowerCase().includes('regioes administrativas'),
            mapImageDataUrl: '',
          })
        }
        return
      } catch (err) {
        if (attempt === 1) {
          await new Promise((r) => setTimeout(r, 350))
        } else {
          failedLayers++
          const reason = err instanceof Error ? err.message : String(err)
          onLog?.(`Aviso: falha ao consultar "${item.title}" após 2 tentativas (${reason}).`)
        }
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, layers.length) }, async () => {
    while (cursor < layers.length) {
      const idx = cursor++
      await queryOneLayer(layers[idx])
    }
  })

  await Promise.all(workers)
  if (failedLayers > 0) {
    onLog?.(`Resumo da consulta: ${results.length} interferência(s), ${failedLayers} camada(s) indisponível(is).`)
  }
  return sortInterferencesOfficial(results)
}

function nextFrames(count = 2): Promise<void> {
  return new Promise((resolve) => {
    let left = count
    const tick = () => {
      if (--left <= 0) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function waitForLayerRender(view: MapView, layer: FeatureLayer | null) {
  // Give ArcGIS WebGL pipeline time to kick off tile/feature refresh before checking .updating
  await new Promise((r) => setTimeout(r, 300))
  try {
    if (layer) {
      if (!layer.loaded) await layer.load()
      const lv = await view.whenLayerView(layer)
      await Promise.race([
        reactiveUtils.whenOnce(() => !lv.updating && !view.updating),
        new Promise((r) => setTimeout(r, 7000)),
      ])
    } else {
      await Promise.race([
        reactiveUtils.whenOnce(() => !view.updating),
        new Promise((r) => setTimeout(r, 6000)),
      ])
    }
  } catch {
    // fallback
  }
  await nextFrames(3)
  await new Promise((r) => setTimeout(r, 100))
}

/**
 * Composites an official-style legend + attribute popup card onto the top-right corner
 * of the captured ArcGIS screenshot (matching DF Legal UGM PDF standard).
 */
async function compositeLegendCard(
  shotDataUrl: string,
  inf: InterferenceResult
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(shotDataUrl)
        return
      }
      ctx.drawImage(img, 0, 0)

      const attrs = inf.attributes && inf.attributes.length > 0 ? inf.attributes.slice(0, 5) : []
      const cardW = Math.min(390, Math.round(img.width * 0.34))
      const rowH = 22
      const cardH = 66 + attrs.length * rowH + 14
      const x = img.width - cardW - 18
      const y = 18

      // Drop shadow & white card
      ctx.save()
      ctx.shadowColor = 'rgba(15, 23, 42, 0.35)'
      ctx.shadowBlur = 12
      ctx.fillStyle = 'rgba(255, 255, 255, 0.96)'
      ctx.fillRect(x, y, cardW, cardH)
      ctx.restore()

      // Card header bar (DF Legal Navy)
      ctx.fillStyle = '#0F3D5E'
      ctx.fillRect(x, y, cardW, 30)
      ctx.fillStyle = '#FFFFFF'
      ctx.font = 'bold 13px Arial, sans-serif'
      ctx.fillText(inf.layerName.slice(0, 44), x + 10, y + 20)

      // Legend swatch + class label
      ctx.fillStyle = inf.legendColor || '#0079C1'
      ctx.fillRect(x + 10, y + 40, 18, 14)
      ctx.strokeStyle = '#334155'
      ctx.lineWidth = 1
      ctx.strokeRect(x + 10, y + 40, 18, 14)

      ctx.fillStyle = '#0F172A'
      ctx.font = 'bold 12px Arial, sans-serif'
      ctx.fillText((inf.legendLabel || inf.layerName).slice(0, 42), x + 36, y + 51)

      // Divider
      ctx.strokeStyle = '#E2E8F0'
      ctx.beginPath()
      ctx.moveTo(x + 10, y + 62)
      ctx.lineTo(x + cardW - 10, y + 62)
      ctx.stroke()

      // Attribute rows
      let ry = y + 80
      for (const attr of attrs) {
        ctx.fillStyle = '#475569'
        ctx.font = 'bold 11px Arial, sans-serif'
        ctx.fillText(`${attr.key}:`, x + 10, ry)
        ctx.fillStyle = '#0F172A'
        ctx.font = '11px Arial, sans-serif'
        const valStr = attr.value.length > 34 ? attr.value.slice(0, 33) + '…' : attr.value
        ctx.fillText(valStr, x + 118, ry)
        ry += rowH
      }

      resolve(canvas.toDataURL('image/jpeg', 0.91))
    }
    img.onerror = () => resolve(shotDataUrl)
    img.src = shotDataUrl
  })
}

export async function captureNativeLayerMaps(
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  onProgress?: (msg: string) => void,
  onLog?: (msg: string) => void
): Promise<{ situationMapDataUrl: string; layerImages: Record<string, string> }> {
  const { view, webMap, operationalLayers } = runtime
  const savedVisibility = new Map<Layer, boolean>()

  const hideAllOperational = () => {
    webMap.layers.forEach((l) => {
      if (l.id === 'ugm-aoi-layer') return
      if (!savedVisibility.has(l)) savedVisibility.set(l, l.visible)
      l.visible = false
    })
    operationalLayers.forEach((op) => {
      if (!savedVisibility.has(op.layer)) savedVisibility.set(op.layer, op.layer.visible)
      op.layer.visible = false
      op.parents.forEach((p) => {
        if (!savedVisibility.has(p)) savedVisibility.set(p, p.visible)
        p.visible = false
      })
    })
  }

  let situationMapDataUrl = item.situationMapDataUrl || ''
  const layerImages: Record<string, string> = {}

  try {
    await showFeatureOnArcGISView(runtime, item.feature)
    await new Promise((r) => setTimeout(r, 200))

    // 1. MAPA 1: SITUAÇÃO
    hideAllOperational()
    onProgress?.(`Capturando Mapa 1 (Situação) — UGM ${item.ugmNumber}/${item.ugmYear}...`)
    await waitForLayerRender(view, null)
    try {
      const sitShot = await view.takeScreenshot({ format: 'jpg', quality: 88, width: 1080, height: 660 })
      situationMapDataUrl = sitShot.dataUrl
    } catch (err) {
      onLog?.(`Aviso: falha ao capturar Mapa 1 do UGM ${item.ugmNumber}: ${err instanceof Error ? err.message : String(err)}`)
    }

    // 2. Capture each selected layer strictly in OFFICIAL ORDER
    const orderedSelected = sortInterferencesOfficial(item.interferences.filter((i) => i.selected))

    for (let idx = 0; idx < orderedSelected.length; idx++) {
      const inf = orderedSelected[idx]
      const target = operationalLayers.find((op) => op.id === inf.layerId)
      if (!target) continue

      const prevLabelsVisible = target.layer.labelsVisible
      try {
        hideAllOperational()
        target.parents.forEach((p) => {
          p.visible = true
        })
        // Temporarily disable vector labels during screenshot to prevent ArcGIS 4.33 WebGL 'vertexStart' crash
        target.layer.labelsVisible = false
        target.layer.visible = true

        onProgress?.(`UGM ${item.ugmNumber} • Mapa ${idx + 2}/${orderedSelected.length + 1}: ${inf.layerName}...`)
        await waitForLayerRender(view, target.layer)
        const shot = await view.takeScreenshot({ format: 'jpg', quality: 86, width: 1080, height: 660 })
        layerImages[inf.id] = await compositeLegendCard(shot.dataUrl, inf)
        await new Promise((r) => setTimeout(r, 180))
      } catch (err) {
        onLog?.(`Aviso: falha ao capturar "${inf.layerName}" no UGM ${item.ugmNumber}: ${err instanceof Error ? err.message : String(err)}`)
        // Immediately hide problematic layer and recover viewport so WebGL never stays blank
        target.layer.visible = false
        await new Promise((r) => setTimeout(r, 300))
        if (situationMapDataUrl) {
          layerImages[inf.id] = await compositeLegendCard(situationMapDataUrl, inf)
        }
      } finally {
        target.layer.labelsVisible = prevLabelsVisible
      }
    }

    return {
      situationMapDataUrl,
      layerImages,
    }
  } finally {
    savedVisibility.forEach((vis, layer) => {
      layer.visible = vis
    })
  }
}

export async function exportEnterprisePrintPdf(
  runtime: UgmMapRuntime,
  settings: PortalSettings,
  title: string
): Promise<string> {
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
