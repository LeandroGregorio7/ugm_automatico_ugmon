import Graphic from '@arcgis/core/Graphic'
import EsriMap from '@arcgis/core/Map'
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
import * as geometryEngine from '@arcgis/core/geometry/geometryEngine'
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

function buildRefPointGraphic(feature: SimpleGeoJSONFeature, isActive = true): Graphic | null {
  if (feature.geometry.type === 'Point') return null
  const refPt = feature.properties?._refPoint
  if (
    !Array.isArray(refPt) ||
    refPt.length < 2 ||
    typeof refPt[0] !== 'number' ||
    typeof refPt[1] !== 'number'
  ) {
    return null
  }
  return new Graphic({
    geometry: new Point({
      longitude: refPt[0],
      latitude: refPt[1],
      spatialReference: { wkid: 4326 },
    }),
    symbol: isActive ? AOI_POINT_SYMBOL : QUEUE_POINT_SYMBOL,
  })
}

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
  const refG = buildRefPointGraphic(feature, true)
  if (refG) runtime.aoiLayer.add(refG)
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
    const refG = buildRefPointGraphic(item.feature, isActive)
    if (refG) runtime.aoiLayer.add(refG)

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
): { legendColor: string; legendOutlineColor: string; legendLabel: string; legendItems: Array<{ color: string; outlineColor: string; label: string; isMatched?: boolean }> } {
  const renderer = layer.renderer as unknown as Record<string, any> | null | undefined

  const colorObjToCss = (c: any): { css: string; alpha: number } => {
    if (!c) return { css: 'transparent', alpha: 0 }
    if (typeof c === 'string') return { css: c, alpha: 1 }
    if (typeof c.r === 'number' && typeof c.g === 'number' && typeof c.b === 'number') {
      const alpha = typeof c.a === 'number' ? (c.a > 1 ? c.a / 255 : c.a) : 1
      if (alpha < 0.04) return { css: 'transparent', alpha: 0 }
      return { css: `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${Math.max(0.45, alpha)})`, alpha }
    }
    if (Array.isArray(c) && c.length >= 3) {
      const alpha = c.length >= 4 ? (c[3] > 1 ? c[3] / 255 : c[3]) : 1
      if (alpha < 0.04) return { css: 'transparent', alpha: 0 }
      return { css: `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${Math.max(0.45, alpha)})`, alpha }
    }
    if (typeof c.toCss === 'function') {
      const css = c.toCss(true)
      return { css, alpha: css.includes(', 0)') || css.includes(',0)') ? 0 : 1 }
    }
    return { css: 'transparent', alpha: 0 }
  }

  const extractSymbolColors = (sym: any): { fill: string; outline: string } => {
    if (!sym) return { fill: '#0079C1', outline: '#0F3D5E' }
    // Handle CIMSymbol (ArcGIS Enterprise Pro-published layers like PDOT, Terracap, Ações Judiciais)
    const cimLayers = sym?.data?.symbol?.symbolLayers
    if (Array.isArray(cimLayers)) {
      let fill = 'transparent'
      let outline = '#0F3D5E'
      for (const sl of cimLayers) {
        if (sl.enable === false) continue
        if (sl.type === 'CIMSolidFill' && sl.color) {
          const parsed = colorObjToCss(sl.color)
          if (parsed.alpha > 0.04) fill = parsed.css
        } else if (sl.type === 'CIMSolidStroke' && sl.color) {
          const parsed = colorObjToCss(sl.color)
          if (parsed.alpha > 0.04) outline = parsed.css
        }
      }
      if (fill !== 'transparent' || outline !== '#0F3D5E') {
        return { fill, outline }
      }
    }
    const fParsed = colorObjToCss(sym.color)
    const oParsed = colorObjToCss(sym.outline?.color)
    if (sym.type === 'simple-line') {
      return { fill: 'transparent', outline: fParsed.alpha > 0.04 ? fParsed.css : '#0079C1' }
    }
    return {
      fill: fParsed.alpha > 0.04 ? fParsed.css : 'transparent',
      outline: oParsed.alpha > 0.04 ? oParsed.css : fParsed.alpha > 0.04 ? '#334155' : '#0079C1',
    }
  }

  const getAttrInsensitive = (fieldName?: string): unknown => {
    if (!fieldName) return undefined
    if (fieldName in attrs) return attrs[fieldName]
    const hit = Object.keys(attrs).find((k) => k.toLowerCase() === fieldName.toLowerCase())
    return hit ? attrs[hit] : undefined
  }

  if (!renderer) {
    return { legendColor: '#0079C1', legendOutlineColor: '#0F3D5E', legendLabel: layer.title || '', legendItems: [{ color: '#0079C1', outlineColor: '#0F3D5E', label: layer.title || '', isMatched: true }] }
  }

  if (renderer.type === 'simple' && renderer.symbol) {
    const { fill, outline } = extractSymbolColors(renderer.symbol)
    const lbl = renderer.label || layer.title || ''
    return {
      legendColor: fill,
      legendOutlineColor: outline,
      legendLabel: lbl,
      legendItems: [{ color: fill, outlineColor: outline, label: lbl, isMatched: true }],
    }
  }

  if (renderer.type === 'unique-value' && Array.isArray(renderer.uniqueValueInfos)) {
    const fields = [renderer.field, renderer.field2, renderer.field3].filter(Boolean) as string[]
    const delim = String(renderer.fieldDelimiter || ',')
    const composedRaw = fields.map((fn) => String(getAttrInsensitive(fn) ?? '').trim()).filter(Boolean).join(delim)
    const normVal = composedRaw.trim().toLowerCase()

    const attrValuesNorm = Object.values(attrs)
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim().toLowerCase())

    let match = renderer.uniqueValueInfos.find(
      (info: any) => normVal !== '' && String(info.value ?? '').trim().toLowerCase() === normVal
    )
    if (!match) {
      match = renderer.uniqueValueInfos.find((info: any) => {
        const iv = String(info.value ?? '').trim().toLowerCase()
        const il = String(info.label ?? '').trim().toLowerCase()
        return (iv && attrValuesNorm.includes(iv)) || (il && attrValuesNorm.includes(il))
      })
    }
    if (!match) {
      match = renderer.uniqueValueInfos.find((info: any) => {
        const iv = String(info.value ?? '').trim().toLowerCase()
        const il = String(info.label ?? '').trim().toLowerCase()
        return attrValuesNorm.some((av) => av.length >= 4 && ((iv && iv.includes(av)) || (il && il.includes(av))))
      })
    }

    if (match) {
      const { fill, outline } = extractSymbolColors(match.symbol)
      const lbl = match.label || String(match.value || layer.title || '')
      const matchedItem = { color: fill, outlineColor: outline, label: lbl, isMatched: true }
      return {
        legendColor: fill,
        legendOutlineColor: outline,
        legendLabel: lbl,
        legendItems: [matchedItem],
      }
    }
    if (renderer.defaultSymbol) {
      const { fill, outline } = extractSymbolColors(renderer.defaultSymbol)
      const lbl = renderer.defaultLabel || layer.title || ''
      return {
        legendColor: fill,
        legendOutlineColor: outline,
        legendLabel: lbl,
        legendItems: [{ color: fill, outlineColor: outline, label: lbl, isMatched: true }],
      }
    }
  }

  if (renderer.type === 'class-breaks' && Array.isArray(renderer.classBreakInfos)) {
    const field = renderer.field as string | undefined
    const numVal = Number(getAttrInsensitive(field))
    const match = renderer.classBreakInfos.find(
      (info: any) => !Number.isNaN(numVal) && numVal >= info.minValue && numVal <= info.maxValue
    )
    if (match) {
      const { fill, outline } = extractSymbolColors(match.symbol)
      const lbl = match.label || layer.title || ''
      return {
        legendColor: fill,
        legendOutlineColor: outline,
        legendLabel: lbl,
        legendItems: [{ color: fill, outlineColor: outline, label: lbl, isMatched: true }],
      }
    }
  }

  return { legendColor: '#0079C1', legendOutlineColor: '#0F3D5E', legendLabel: layer.title || '' }
}

function summarizeAttributes(
  attrs: Record<string, unknown>,
  layerTitle: string,
  legendLabel: string
): {
  finding: string
  detail: string
  cleanAttributes: Array<{ key: string; value: string }>
  resolvedClassLabel: string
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

  const displayTitle = layerTitle
    .replace(/^(geoportal|terrageo|sisdia|df\s*legal)\s*[-–—:]\s*/i, '')
    .trim()
  const titleLow = displayTitle.toLowerCase()
  const isJudicialLayer = titleLow.includes('judicial') || titleLow.includes('judiciais')
  const isPdotLayer = titleLow.includes('pdot') || (titleLow.includes('zoneamento') && !titleLow.includes('apa') && !titleLow.includes('parque'))

  let finding = ''
  let resolvedClassLabel = ''
  if (isJudicialLayer) {
    const cnjEntry = entries.find(([k]) => {
      const kl = k.toLowerCase()
      return kl.includes('processo_pje') || kl.includes('cnj') || kl === 'nr_processo' || kl === 'processo'
    })
    const seiEntry = entries.find(([k]) => k.toLowerCase().includes('sei'))
    const parts: string[] = []
    if (cnjEntry) parts.push(`Processo CNJ/PJe: ${String(cnjEntry[1]).trim()}`)
    if (seiEntry) parts.push(`SEI: ${String(seiEntry[1]).trim()}`)
    if (parts.length === 0) {
      const fallback = entries.find(([, v]) => !['urbano', 'rural'].includes(String(v).trim().toLowerCase()))
      if (fallback) parts.push(String(fallback[1]).trim())
    }
    finding = parts.length > 0 ? `${displayTitle} — ${parts.join(' | ')}` : displayTitle
  } else if (isPdotLayer) {
    const macroEntry = entries.find(([k]) => k.toLowerCase().includes('macrozona'))
    const zonaEntry = entries.find(([k]) => {
      const kl = k.toLowerCase()
      return (
        (kl.includes('zona') && !kl.includes('macrozona') && !kl.includes('subzona')) ||
        kl === 'nom_nome' ||
        kl.includes('classe')
      )
    })
    const subzonaEntry = entries.find(([k]) => k.toLowerCase().includes('subzona'))
    const siglaEntry = entries.find(([k]) => k.toLowerCase().includes('sigla') || k.toLowerCase() === 'sig_sigla')

    const macroVal = macroEntry ? String(macroEntry[1]).trim() : ''
    const zonaVal = zonaEntry ? String(zonaEntry[1]).trim() : (legendLabel && legendLabel !== layerTitle ? legendLabel.trim() : '')
    const subzonaVal = subzonaEntry ? String(subzonaEntry[1]).trim() : ''
    const siglaVal = siglaEntry ? String(siglaEntry[1]).trim() : ''

    const parts: string[] = []
    if (macroVal) parts.push(macroVal)
    if (zonaVal && zonaVal.toLowerCase() !== macroVal.toLowerCase()) parts.push(zonaVal)
    if (subzonaVal && !parts.some((p) => p.toLowerCase() === subzonaVal.toLowerCase())) parts.push(subzonaVal)

    let pdotText = parts.join(' — ')
    if (siglaVal && !pdotText.toLowerCase().includes(siglaVal.toLowerCase())) {
      pdotText = pdotText ? `${pdotText} (${siglaVal})` : siglaVal
    }
    resolvedClassLabel = pdotText
    finding = pdotText ? `${displayTitle}: ${pdotText}` : displayTitle
  } else {
    const bestValues: string[] = []
    const usedKeys = new Set<string>()
    for (const p of preferred) {
      const hit = entries.find(([k]) => {
        if (usedKeys.has(k)) return false
        const kl = k.toLowerCase()
        if (p === 'zona' && (kl.includes('macrozona') || kl.includes('subzona'))) return false
        return kl === p || kl.includes(p)
      })
      if (hit) {
        usedKeys.add(hit[0])
        const v = String(hit[1]).trim()
        if (v && !bestValues.some((b) => b.toLowerCase() === v.toLowerCase())) {
          bestValues.push(v)
        }
      }
      if (bestValues.length >= 2) break
    }

    const label =
      bestValues.length > 0
        ? bestValues.join(' — ')
        : legendLabel && legendLabel !== layerTitle
        ? legendLabel
        : entries[0]?.[1]
        ? String(entries[0][1]).trim()
        : ''

    resolvedClassLabel = label
    finding = label ? `${displayTitle}: ${label}` : displayTitle
  }
  const cleanAttributes = entries.slice(0, 8).map(([key, v]) => ({ key, value: String(v).trim() }))
  const detail = cleanAttributes.map((a) => `${a.key}: ${a.value}`).join(' | ')
  return { finding, detail, cleanAttributes, resolvedClassLabel }
}

interface ClassProportionEntry {
  key: string
  label: string
  color: string
  outlineColor: string
  areaSqm: number
  attrs: Record<string, unknown>
  finding: string
  detail: string
  cleanAttributes: Array<{ key: string; value: string }>
}

function normalizePolygonToWgs84(poly: Polygon, targetWkid?: number): Polygon | null {
  try {
    if (poly.spatialReference?.wkid === targetWkid) return poly
    if (targetWkid === 4326 && poly.spatialReference?.isWebMercator) {
      const geo = webMercatorUtils.webMercatorToGeographic(poly)
      if (geo && geo.type === 'polygon') return geo as Polygon
    }
  } catch {
    // ignore
  }
  return null
}

function analyzeLayerFeatures(
  item: DiscoveredOperationalLayer,
  geom: Point | Polygon,
  features: __esri.Graphic[],
  onLog?: (msg: string) => void
): InterferenceResult | null {
  if (!features || features.length === 0) return null

  const isJudicial =
    item.title.toLowerCase().includes('judicial') || item.title.toLowerCase().includes('judiciais')
  const displayTitle = item.title
    .replace(/^(geoportal|terrageo|sisdia|df\s*legal)\s*[-–—:]\s*/i, '')
    .trim()

  const ugmArea =
    geom.type === 'polygon' ? Math.abs(geometryEngine.geodesicArea(geom, 'square-meters')) : 0
  const ugmWkid = geom.spatialReference?.wkid

  let hasValidAreaCalc = false
  const classMap = new Map<string, ClassProportionEntry>()

  for (const feat of features) {
    const attrs = (feat.attributes || {}) as Record<string, unknown>
    const leg = resolveLegendFromRenderer(item.layer, attrs)
    const sum = summarizeAttributes(attrs, item.title, leg.legendLabel)
    const rawLabel = (sum.resolvedClassLabel || leg.legendLabel || item.title).trim()
    const classKey = (isJudicial ? sum.finding : rawLabel).toLowerCase()

    let areaSqm = 0
    if (geom.type === 'polygon' && ugmArea > 1 && feat.geometry && feat.geometry.type === 'polygon') {
      try {
        const normPoly = normalizePolygonToWgs84(feat.geometry as Polygon, ugmWkid)
        if (normPoly) {
          const inter = geometryEngine.intersect(geom, normPoly)
          if (inter && inter.type === 'polygon') {
            areaSqm = Math.abs(geometryEngine.geodesicArea(inter as Polygon, 'square-meters'))
            hasValidAreaCalc = true
          } else {
            hasValidAreaCalc = true
          }
        }
      } catch {
        // ignore geometry error
      }
    }

    const existing = classMap.get(classKey)
    if (existing) {
      existing.areaSqm += areaSqm
    } else {
      classMap.set(classKey, {
        key: classKey,
        label: rawLabel || item.title,
        color: leg.legendColor,
        outlineColor: leg.legendOutlineColor,
        areaSqm,
        attrs,
        finding: sum.finding,
        detail: sum.detail,
        cleanAttributes: sum.cleanAttributes,
      })
    }
  }

  let classes = Array.from(classMap.values())

  // Minimum overlap rule (>= 15% total across the layer) for polygon UGMs
  if (geom.type === 'polygon' && ugmArea > 1 && hasValidAreaCalc) {
    const totalOverlapArea = classes.reduce((acc, c) => acc + c.areaSqm, 0)
    const totalRatio = totalOverlapArea / ugmArea
    if (totalRatio < 0.15) {
      onLog?.(`Ignorada por sobreposição residual (${(totalRatio * 100).toFixed(1)}% < 15%): ${item.title}`)
      return null
    }
    // Sort descending by intersection area (maior proporção -> menor proporção)
    classes.sort((a, b) => b.areaSqm - a.areaSqm)
    // Filter out tiny <1% boundary slivers when at least one meaningful class exists
    const meaningful = classes.filter((c) => c.areaSqm / ugmArea >= 0.01)
    if (meaningful.length > 0) classes = meaningful
  }

  const primary = classes[0]
  let finalFinding = primary.finding
  let finalDetail = primary.detail || `${features.length} registro(s) intersectado(s)`
  let finalLegendLabel = primary.label
  let finalLegendItems: Array<{ color: string; outlineColor: string; label: string; isMatched?: boolean }> = []

  if (classes.length >= 2 && !isJudicial) {
    const totalArea = classes.reduce((acc, c) => acc + c.areaSqm, 0)
    const denom = hasValidAreaCalc && totalArea > 0 ? Math.max(ugmArea, totalArea) : 0
    const rawPcts = classes.map((c) =>
      denom > 0 ? Math.max(1, Math.round((c.areaSqm / denom) * 100)) : Math.round(100 / classes.length)
    )
    // If classes cover essentially the whole UGM (>=95%), normalize percentages to sum cleanly to 100%
    if (denom > 0 && totalArea >= ugmArea * 0.95) {
      const pctSum = rawPcts.reduce((a, b) => a + b, 0)
      if (pctSum !== 100 && rawPcts.length > 0) {
        rawPcts[0] = Math.max(1, rawPcts[0] + (100 - pctSum))
      }
    }

    const taggedParts = classes.map((c, idx) => {
      const pct = rawPcts[idx]
      const propTag =
        idx === 0
          ? `${pct}% — maior proporção`
          : idx === classes.length - 1
          ? `${pct}% — menor proporção`
          : `${pct}%`
      return {
        ...c,
        pct,
        taggedLabel: `${c.label} (${propTag})`,
      }
    })

    const joinedNames =
      taggedParts.length === 2
        ? `${taggedParts[0].taggedLabel} e ${taggedParts[1].taggedLabel}`
        : `${taggedParts
            .slice(0, -1)
            .map((t) => t.taggedLabel)
            .join(', ')} e ${taggedParts[taggedParts.length - 1].taggedLabel}`

    finalFinding = `${displayTitle}: ${joinedNames}`
    finalLegendLabel = taggedParts[0].taggedLabel
    finalDetail = taggedParts.map((t) => t.taggedLabel).join(' | ')
    finalLegendItems = taggedParts.map((t) => ({
      color: t.color,
      outlineColor: t.outlineColor,
      label: t.taggedLabel,
      isMatched: true,
    }))
  } else if (classes.length >= 2 && isJudicial) {
    finalFinding = classes.map((c) => c.finding.replace(`${displayTitle} — `, '')).join(' ; ')
    finalFinding = `${displayTitle} — ${finalFinding}`
    finalLegendItems = classes.map((c) => ({
      color: c.color,
      outlineColor: c.outlineColor,
      label: c.label,
      isMatched: true,
    }))
  } else {
    finalLegendItems = [
      {
        color: primary.color,
        outlineColor: primary.outlineColor,
        label: primary.label || item.title,
        isMatched: true,
      },
    ]
  }

  return {
    id: uid('inf'),
    layerId: item.id,
    group: item.group,
    layerName: item.title,
    findingText: finalFinding,
    detailText: finalDetail,
    attributes: primary.cleanAttributes,
    legendColor: primary.color,
    legendOutlineColor: primary.outlineColor,
    legendLabel: finalLegendLabel,
    legendItems: finalLegendItems,
    isJudicial,
    featureCount: features.length,
    source: `Monitora-DF / ${item.groupTitle}`,
    selected:
      !item.title.toLowerCase().includes('regiões administrativas') &&
      !item.title.toLowerCase().includes('regioes administrativas'),
    mapImageDataUrl: '',
  }
}

export async function refreshInterferenceClasses(
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  inf: InterferenceResult
): Promise<Partial<InterferenceResult> | null> {
  const target = runtime.operationalLayers.find((op) => op.id === inf.layerId)
  if (!target) return null
  try {
    if (!target.layer.loaded) await target.layer.load()
    const geom = geojsonToArcGISGeometry(item.feature)
    const query = target.layer.createQuery()
    query.geometry = geom
    query.spatialRelationship = 'intersects'
    query.outFields = ['*']
    query.returnGeometry = geom.type === 'polygon'
    if (geom.type === 'polygon') query.outSpatialReference = geom.spatialReference
    const res = await target.layer.queryFeatures(query)
    if (!res.features.length) return null
    const built = analyzeLayerFeatures(target, geom, res.features)
    if (!built) return null
    return {
      findingText: built.findingText,
      detailText: built.detailText,
      attributes: built.attributes,
      legendColor: built.legendColor,
      legendOutlineColor: built.legendOutlineColor,
      legendLabel: built.legendLabel,
      legendItems: built.legendItems,
      featureCount: built.featureCount,
    }
  } catch {
    return null
  }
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
        query.returnGeometry = geom.type === 'polygon'
        if (geom.type === 'polygon') query.outSpatialReference = geom.spatialReference
        const res = await item.layer.queryFeatures(query)
        if (res.features.length > 0) {
          const built = analyzeLayerFeatures(item, geom, res.features, onLog)
          if (built) {
            results.push(built)
          }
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
  await new Promise((r) => setTimeout(r, 520))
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

      const wrapText = (text: string, maxW: number, maxLines = 4): string[] => {
        const words = String(text || '').split(/\s+/)
        const lines: string[] = []
        let line = ''
        for (const w of words) {
          const test = line ? `${line} ${w}` : w
          if (ctx.measureText(test).width > maxW && line) {
            lines.push(line)
            line = w
          } else {
            line = test
          }
        }
        if (line) lines.push(line)
        return lines.length > 0 ? lines.slice(0, maxLines) : ['—']
      }

      const drawSwatch = (sx: number, sy: number, fillCss: string, outlineCss: string) => {
        if (fillCss && fillCss !== 'transparent') {
          ctx.fillStyle = fillCss
          ctx.fillRect(sx, sy, 22, 14)
        } else {
          ctx.fillStyle = '#FFFFFF'
          ctx.fillRect(sx, sy, 22, 14)
        }
        ctx.strokeStyle = outlineCss || '#0F3D5E'
        ctx.lineWidth = !fillCss || fillCss === 'transparent' ? 2.6 : 1.4
        ctx.strokeRect(sx, sy, 22, 14)
      }

      // MODE A: AÇÕES JUDICIAIS -> Full legible attribute popup (CNJ/PJe, SEI, Objeto, Responsável, Escritório)
      if (inf.isJudicial) {
        const attrs = (inf.attributes || [])
          .filter((at) => !['urbano', 'rural'].includes(at.value.trim().toLowerCase()))
          .slice(0, 7)
        const cardW = Math.min(470, Math.round(img.width * 0.44))
        const keyColW = 136
        const valColX = keyColW + 14
        const valMaxW = cardW - valColX - 12

        ctx.font = '11px Arial, sans-serif'
        const preparedRows = attrs.map((attr) => ({
          key: attr.key.length > 19 ? attr.key.slice(0, 18) + '…' : attr.key,
          valLines: wrapText(attr.value, valMaxW, 4),
        }))

        const totalLines = preparedRows.reduce((acc, r) => acc + r.valLines.length, 0)
        const cardH = Math.min(img.height - 28, 72 + totalLines * 15 + preparedRows.length * 6 + 10)
        const x = img.width - cardW - 14
        const y = 14

        ctx.save()
        ctx.shadowColor = 'rgba(15, 23, 42, 0.38)'
        ctx.shadowBlur = 12
        ctx.fillStyle = 'rgba(255, 255, 255, 0.96)'
        ctx.fillRect(x, y, cardW, cardH)
        ctx.restore()
        ctx.strokeStyle = '#CBD5E1'
        ctx.lineWidth = 1
        ctx.strokeRect(x, y, cardW, cardH)

        ctx.fillStyle = '#0F3D5E'
        ctx.fillRect(x, y, cardW, 30)
        ctx.fillStyle = '#FFFFFF'
        ctx.font = 'bold 13px Arial, sans-serif'
        ctx.fillText(`POPUP — ${inf.layerName}`.slice(0, 52), x + 10, y + 20)

        drawSwatch(x + 10, y + 39, inf.legendColor || 'transparent', inf.legendOutlineColor || '#1D4ED8')
        ctx.fillStyle = '#0F172A'
        ctx.font = 'bold 12px Arial, sans-serif'
        ctx.fillText((inf.legendLabel || inf.layerName).slice(0, 48), x + 40, y + 50)

        ctx.strokeStyle = '#E2E8F0'
        ctx.beginPath()
        ctx.moveTo(x + 10, y + 61)
        ctx.lineTo(x + cardW - 10, y + 61)
        ctx.stroke()

        let ry = y + 77
        for (const row of preparedRows) {
          if (ry > y + cardH - 10) break
          ctx.fillStyle = '#475569'
          ctx.font = 'bold 11px Arial, sans-serif'
          ctx.fillText(`${row.key}:`, x + 10, ry)
          ctx.fillStyle = '#0F172A'
          ctx.font = '11px Arial, sans-serif'
          for (const vLine of row.valLines) {
            if (ry > y + cardH - 8) break
            ctx.fillText(vLine, x + valColX, ry)
            ry += 15
          }
          ry += 6
        }

        resolve(canvas.toDataURL('image/jpeg', 0.92))
        return
      }

      // MODE B: ALL OTHER LAYERS -> High-legibility COLOR LEGEND (all intersected classes ordered by proportion)
      const items =
        inf.legendItems && inf.legendItems.length > 0
          ? inf.legendItems.slice(0, 8)
          : [
              {
                color: inf.legendColor || '#0079C1',
                outlineColor: inf.legendOutlineColor || '#0F3D5E',
                label: inf.legendLabel || inf.layerName,
                isMatched: true,
              },
            ]

      const cardW = Math.min(480, Math.round(img.width * 0.46))
      ctx.font = 'bold 12.5px Arial, sans-serif'
      const wrappedItems = items.map((it) => ({
        ...it,
        lines: wrapText(it.label || inf.layerName, cardW - 56, 4),
      }))
      const lineH = 17
      const totalLabelLines = wrappedItems.reduce((acc, it) => acc + it.lines.length, 0)
      const cardH = Math.min(img.height - 28, 44 + totalLabelLines * lineH + wrappedItems.length * 10 + 8)
      const x = img.width - cardW - 14
      const y = 14

      ctx.save()
      ctx.shadowColor = 'rgba(15, 23, 42, 0.38)'
      ctx.shadowBlur = 12
      ctx.fillStyle = 'rgba(255, 255, 255, 0.97)'
      ctx.fillRect(x, y, cardW, cardH)
      ctx.restore()
      ctx.strokeStyle = '#64748B'
      ctx.lineWidth = 1.4
      ctx.strokeRect(x, y, cardW, cardH)

      // Legend header
      ctx.fillStyle = '#0F3D5E'
      ctx.fillRect(x, y, cardW, 30)
      ctx.fillStyle = '#FFFFFF'
      ctx.font = 'bold 13px Arial, sans-serif'
      ctx.fillText(
        `LEGENDA — ${inf.layerName.replace(/^(geoportal|terrageo|sisdia|df\s*legal)\s*[-–—:]\s*/i, '').trim()}`.slice(0, 54),
        x + 10,
        y + 20
      )

      let ly = y + 42
      for (const it of wrappedItems) {
        if (ly > y + cardH - 12) break
        if (it.isMatched) {
          ctx.fillStyle = 'rgba(0, 121, 193, 0.09)'
          ctx.fillRect(x + 6, ly - 4, cardW - 12, it.lines.length * lineH + 7)
        }
        drawSwatch(x + 11, ly, it.color, it.outlineColor)
        ctx.fillStyle = '#0F172A'
        ctx.font = it.isMatched ? 'bold 12.5px Arial, sans-serif' : '12px Arial, sans-serif'
        for (const l of it.lines) {
          ctx.fillText(l, x + 42, ly + 12)
          ly += lineH
        }
        ly += 10
      }

      resolve(canvas.toDataURL('image/jpeg', 0.92))
    }
    img.onerror = () => resolve(shotDataUrl)
    img.src = shotDataUrl
  })
}

/**
 * Composites the DF/RA Zoom-Out Overview Inset Map into the bottom-right corner of Mapa 1 (Situação).
 */
async function compositeOverviewInset(
  mainMapDataUrl: string,
  overviewDataUrl: string
): Promise<string> {
  if (!mainMapDataUrl || !overviewDataUrl) return mainMapDataUrl
  return new Promise((resolve) => {
    const mainImg = new Image()
    const ovImg = new Image()
    let loaded = 0
    const onDone = () => {
      if (++loaded < 2) return
      const canvas = document.createElement('canvas')
      canvas.width = mainImg.width
      canvas.height = mainImg.height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        resolve(mainMapDataUrl)
        return
      }
      ctx.drawImage(mainImg, 0, 0)

      const insetW = Math.round(mainImg.width * 0.38)
      const insetH = Math.round(insetW * 0.68)
      const ix = mainImg.width - insetW - 14
      const iy = mainImg.height - insetH - 14

      ctx.save()
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)'
      ctx.shadowBlur = 10
      ctx.fillStyle = '#FFFFFF'
      ctx.fillRect(ix - 3, iy - 22, insetW + 6, insetH + 25)
      ctx.restore()

      ctx.fillStyle = '#0F3D5E'
      ctx.fillRect(ix - 3, iy - 22, insetW + 6, 20)
      ctx.fillStyle = '#FFFFFF'
      ctx.font = 'bold 11px Arial, sans-serif'
      ctx.fillText('LOCALIZAÇÃO GERAL (RA / DF)', ix + 4, iy - 8)

      ctx.drawImage(ovImg, ix, iy, insetW, insetH)
      ctx.strokeStyle = '#0F3D5E'
      ctx.lineWidth = 2
      ctx.strokeRect(ix - 3, iy - 22, insetW + 6, insetH + 25)

      resolve(canvas.toDataURL('image/jpeg', 0.92))
    }
    mainImg.onload = onDone
    ovImg.onload = onDone
    mainImg.onerror = () => resolve(mainMapDataUrl)
    ovImg.onerror = () => resolve(mainMapDataUrl)
    mainImg.src = mainMapDataUrl
    ovImg.src = overviewDataUrl
  })
}

export async function captureNativeLayerMaps(
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  onProgress?: (msg: string) => void,
  onLog?: (msg: string) => void,
  captureZoom: number | 'current' = 17
): Promise<{ situationMapDataUrl: string; overviewMapDataUrl: string; layerImages: Record<string, string> }> {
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
  let overviewMapDataUrl = item.overviewMapDataUrl || ''
  const layerImages: Record<string, string> = {}

  try {
    // Save user's exact zoom BEFORE moving the map for the overview inset!
    const savedUserZoom = Math.max(14, Math.min(20, Math.round(view.zoom || 17)))
    const effectiveZoom = captureZoom === 'current' ? savedUserZoom : captureZoom

    const geom = geojsonToArcGISGeometry(item.feature)
    const centerPt = new Point({
      longitude: item.metrics.lon,
      latitude: item.metrics.lat,
      spatialReference: { wkid: 4326 },
    })

    hideAllOperational()

    // 0. OVERVIEW INSET MAP (RA / neighborhood scale at zoom 14.5 with bold red marker — matches UGM 558/2026 PDF!)
    try {
      onProgress?.(`Capturando Localização Geral (RA) — UGM ${item.ugmNumber}/${item.ugmYear}...`)
      runtime.aoiLayer.removeAll()
      runtime.aoiLayer.add(
        new Graphic({
          geometry: centerPt,
          symbol: new SimpleMarkerSymbol({
            style: 'circle',
            color: [220, 38, 38, 0.95],
            size: 18,
            outline: new SimpleLineSymbol({ color: [255, 255, 255, 1], width: 2.5 }),
          }),
        })
      )
      await view.goTo({ target: centerPt, zoom: 14.5 }, { animate: false })
      await waitForLayerRender(view, null)
      const ovShot = await view.takeScreenshot({ format: 'jpg', quality: 88, width: 520, height: 355 })
      overviewMapDataUrl = ovShot.dataUrl
    } catch {
      // ignore inset error
    }

    // 1. MAPA 1: SITUAÇÃO (restore/apply exact effectiveZoom!)
    runtime.aoiLayer.removeAll()
    runtime.aoiLayer.add(
      new Graphic({
        geometry: geom,
        symbol: geom.type === 'point' ? AOI_POINT_SYMBOL : AOI_POLY_SYMBOL,
      })
    )
    const capRefG = buildRefPointGraphic(item.feature, true)
    if (capRefG) runtime.aoiLayer.add(capRefG)
    if (geom.type === 'point' || captureZoom === 'current') {
      await view.goTo({ target: centerPt, zoom: effectiveZoom }, { animate: false })
    } else if (geom.extent) {
      await view.goTo(geom.extent.expand(1.6), { animate: false })
    }
    await new Promise((r) => setTimeout(r, 250))

    onProgress?.(`Capturando Mapa 1 (Situação) — UGM ${item.ugmNumber}/${item.ugmYear}...`)
    await waitForLayerRender(view, null)
    try {
      const sitShot = await view.takeScreenshot({ format: 'jpg', quality: 90, width: 1120, height: 690 })
      situationMapDataUrl = overviewMapDataUrl
        ? await compositeOverviewInset(sitShot.dataUrl, overviewMapDataUrl)
        : sitShot.dataUrl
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
      const prevMinScale = target.layer.minScale
      const prevMaxScale = target.layer.maxScale
      try {
        hideAllOperational()
        target.parents.forEach((p) => {
          p.visible = true
        })
        // Temporarily disable vector labels during screenshot to prevent ArcGIS 4.33 WebGL 'vertexStart' crash
        target.layer.labelsVisible = false
        target.layer.minScale = 0
        target.layer.maxScale = 0
        target.layer.visible = true

        onProgress?.(`UGM ${item.ugmNumber} • Mapa ${idx + 2}/${orderedSelected.length + 1}: ${inf.layerName}...`)
        let judicialGraphic: Graphic | null = null
        const prevCenter = view.center ? view.center.clone() : null
        const prevZoomVal = view.zoom

        if (inf.isJudicial) {
          try {
            const jq = target.layer.createQuery()
            jq.geometry = geom
            jq.spatialRelationship = 'intersects'
            jq.returnGeometry = true
            jq.outFields = []
            const jRes = await target.layer.queryFeatures(jq)
            const jGeom = jRes.features[0]?.geometry
            if (jGeom && jGeom.extent) {
              judicialGraphic = new Graphic({
                geometry: jGeom,
                symbol: new SimpleFillSymbol({
                  color: [34, 211, 238, 0.06],
                  outline: { color: [34, 211, 238, 1], width: 2.8 },
                }),
              })
              runtime.aoiLayer.add(judicialGraphic)
              const targetExt = geom.extent ? jGeom.extent.union(geom.extent) : jGeom.extent
              await view.goTo(targetExt.expand(1.25), { animate: false })
            }
          } catch {
            // fallback to normal framing if judicial geometry fails
          }
        }

        await waitForLayerRender(view, target.layer)
        const shot = await view.takeScreenshot({ format: 'jpg', quality: 86, width: 1080, height: 660 })
        layerImages[inf.id] = await compositeLegendCard(shot.dataUrl, inf)

        if (judicialGraphic) {
          runtime.aoiLayer.remove(judicialGraphic)
          if (prevCenter) {
            try {
              await view.goTo({ target: prevCenter, zoom: prevZoomVal }, { animate: false })
            } catch {
              // ignore
            }
          }
        }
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
        target.layer.minScale = prevMinScale
        target.layer.maxScale = prevMaxScale
      }
    }

    return {
      situationMapDataUrl,
      overviewMapDataUrl,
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


/**
 * Quickly recaptures ONLY Mapa 1 (Situação) with a custom zoom level (or the current MapView framing)
 * while keeping the DF/RA overview inset composited in the bottom-right corner.
 */
export async function recaptureSituationMapOnly(
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  zoomOption: number | 'current'
): Promise<string> {
  const { view, webMap, operationalLayers } = runtime
  const savedVisibility = new Map<Layer, boolean>()

  webMap.layers.forEach((l) => {
    if (l.id === 'ugm-aoi-layer') return
    savedVisibility.set(l, l.visible)
    l.visible = false
  })
  operationalLayers.forEach((op) => {
    savedVisibility.set(op.layer, op.layer.visible)
    op.layer.visible = false
  })

  try {
    const geom = geojsonToArcGISGeometry(item.feature)
    runtime.aoiLayer.removeAll()
    runtime.aoiLayer.add(
      new Graphic({
        geometry: geom,
        symbol: geom.type === 'point' ? AOI_POINT_SYMBOL : AOI_POLY_SYMBOL,
      })
    )
    const capRefG = buildRefPointGraphic(item.feature, true)
    if (capRefG) runtime.aoiLayer.add(capRefG)

    if (zoomOption !== 'current') {
      const centerPt = new Point({
        longitude: item.metrics.lon,
        latitude: item.metrics.lat,
        spatialReference: { wkid: 4326 },
      })
      await view.goTo({ target: centerPt, zoom: zoomOption }, { animate: false })
    }
    await waitForLayerRender(view, null)
    const sitShot = await view.takeScreenshot({ format: 'jpg', quality: 90, width: 1120, height: 690 })
    return item.overviewMapDataUrl
      ? await compositeOverviewInset(sitShot.dataUrl, item.overviewMapDataUrl)
      : sitShot.dataUrl
  } finally {
    savedVisibility.forEach((vis, layer) => {
      layer.visible = vis
    })
  }
}


/**
 * Recaptures ONLY one specific interference map using the user's CURRENT WebMap pan & zoom,
 * keeping its layer isolated and compositing its official legend / judicial popup card.
 */
export async function recaptureSingleInterferenceMap(
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  inf: InterferenceResult
): Promise<string> {
  const { view, webMap, operationalLayers } = runtime
  const target = operationalLayers.find((op) => op.id === inf.layerId)
  if (!target) return inf.mapImageDataUrl

  const savedVisibility = new Map<Layer, boolean>()
  webMap.layers.forEach((l) => {
    if (l.id === 'ugm-aoi-layer') return
    savedVisibility.set(l, l.visible)
    l.visible = false
  })
  operationalLayers.forEach((op) => {
    savedVisibility.set(op.layer, op.layer.visible)
    op.layer.visible = false
    op.parents.forEach((p) => {
      if (!savedVisibility.has(p)) savedVisibility.set(p, p.visible)
      p.visible = false
    })
  })

  const prevLabelsVisible = target.layer.labelsVisible
  const prevMinScale = target.layer.minScale
  const prevMaxScale = target.layer.maxScale

  try {
    const geom = geojsonToArcGISGeometry(item.feature)
    runtime.aoiLayer.removeAll()
    runtime.aoiLayer.add(
      new Graphic({
        geometry: geom,
        symbol: geom.type === 'point' ? AOI_POINT_SYMBOL : AOI_POLY_SYMBOL,
      })
    )
    const refG = buildRefPointGraphic(item.feature, true)
    if (refG) runtime.aoiLayer.add(refG)

    target.parents.forEach((p) => {
      p.visible = true
    })
    target.layer.labelsVisible = false
    target.layer.minScale = 0
    target.layer.maxScale = 0
    target.layer.visible = true

    await waitForLayerRender(view, target.layer)
    const shot = await view.takeScreenshot({ format: 'jpg', quality: 88, width: 1080, height: 660 })
    return await compositeLegendCard(shot.dataUrl, inf)
  } finally {
    target.layer.labelsVisible = prevLabelsVisible
    target.layer.minScale = prevMinScale
    target.layer.maxScale = prevMaxScale
    savedVisibility.forEach((vis, layer) => {
      layer.visible = vis
    })
  }
}


/**
 * Isolates a single interference layer LIVE on the interactive ArcGIS WebMap on the left
 * so the user can freely drag, pan, and zoom with the mouse wheel seeing that exact layer!
 */
export async function isolateInterferenceLayerLive(
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  inf: InterferenceResult
): Promise<boolean> {
  const { view, webMap, operationalLayers } = runtime
  const target = operationalLayers.find((op) => op.id === inf.layerId)
  if (!target) return false

  webMap.layers.forEach((l) => {
    if (l.id === 'ugm-aoi-layer') return
    l.visible = false
  })
  operationalLayers.forEach((op) => {
    op.layer.visible = false
    op.parents.forEach((p) => {
      p.visible = false
    })
  })

  const geom = geojsonToArcGISGeometry(item.feature)
  runtime.aoiLayer.removeAll()
  runtime.aoiLayer.add(
    new Graphic({
      geometry: geom,
      symbol: geom.type === 'point' ? AOI_POINT_SYMBOL : AOI_POLY_SYMBOL,
    })
  )
  const refG = buildRefPointGraphic(item.feature, true)
  if (refG) runtime.aoiLayer.add(refG)

  target.parents.forEach((p) => {
    p.visible = true
  })
  target.layer.minScale = 0
  target.layer.maxScale = 0
  target.layer.visible = true

  // Center on the UGM if currently far away
  try {
    if (geom.extent) {
      await view.goTo({ target: geom.extent.center, zoom: Math.min(view.zoom || 16, 16) }, { animate: true })
    } else if (geom.type === 'point') {
      await view.goTo({ target: geom, zoom: Math.min(view.zoom || 16, 16) }, { animate: true })
    }
  } catch {
    // ignore
  }
  return true
}

/**
 * Dynamic zoom & full-layer framing for ANY interference card:
 * - 'zoom-out': zooms out 1.5 levels on that layer and recaptures immediately
 * - 'zoom-in': zooms in 1.5 levels on that layer and recaptures immediately
 * - 'fit-layer': queries the intersected feature's full polygon, outlines it in cyan, zooms out to show the ENTIRE polygon + UGM, and recaptures!
 */
export async function recaptureInterferenceDynamic(
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  inf: InterferenceResult,
  mode: 'zoom-out' | 'zoom-in' | 'fit-layer'
): Promise<string> {
  const { view, webMap, operationalLayers } = runtime
  const target = operationalLayers.find((op) => op.id === inf.layerId)
  if (!target) return inf.mapImageDataUrl

  const savedVisibility = new Map<Layer, boolean>()
  webMap.layers.forEach((l) => {
    if (l.id === 'ugm-aoi-layer') return
    savedVisibility.set(l, l.visible)
    l.visible = false
  })
  operationalLayers.forEach((op) => {
    savedVisibility.set(op.layer, op.layer.visible)
    op.layer.visible = false
    op.parents.forEach((p) => {
      if (!savedVisibility.has(p)) savedVisibility.set(p, p.visible)
      p.visible = false
    })
  })

  const prevLabelsVisible = target.layer.labelsVisible
  const prevMinScale = target.layer.minScale
  const prevMaxScale = target.layer.maxScale
  let highlightGraphic: Graphic | null = null

  try {
    const geom = geojsonToArcGISGeometry(item.feature)
    runtime.aoiLayer.removeAll()
    runtime.aoiLayer.add(
      new Graphic({
        geometry: geom,
        symbol: geom.type === 'point' ? AOI_POINT_SYMBOL : AOI_POLY_SYMBOL,
      })
    )
    const refG = buildRefPointGraphic(item.feature, true)
    if (refG) runtime.aoiLayer.add(refG)

    target.parents.forEach((p) => {
      p.visible = true
    })
    target.layer.labelsVisible = false
    target.layer.minScale = 0
    target.layer.maxScale = 0
    target.layer.visible = true

    if (mode === 'fit-layer') {
      try {
        const q = target.layer.createQuery()
        q.geometry = geom
        q.spatialRelationship = 'intersects'
        q.returnGeometry = true
        q.outFields = []
        const res = await target.layer.queryFeatures(q)
        const fGeom = res.features[0]?.geometry
        if (fGeom && fGeom.extent) {
          highlightGraphic = new Graphic({
            geometry: fGeom,
            symbol: new SimpleFillSymbol({
              color: [34, 211, 238, 0.06],
              outline: { color: [34, 211, 238, 1], width: 2.8 },
            }),
          })
          runtime.aoiLayer.add(highlightGraphic)
          const ext = geom.extent ? fGeom.extent.union(geom.extent) : fGeom.extent
          await view.goTo(ext.expand(1.25), { animate: false })
        }
      } catch {
        const curZ = view.zoom || 15
        await view.goTo({ zoom: Math.max(9, curZ - 2.5) }, { animate: false })
      }
    } else {
      const curZ = view.zoom || 16
      const nextZ = mode === 'zoom-out' ? Math.max(8, curZ - 1.5) : Math.min(20, curZ + 1.5)
      await view.goTo({ zoom: nextZ }, { animate: false })
    }

    await waitForLayerRender(view, target.layer)
    const shot = await view.takeScreenshot({ format: 'jpg', quality: 88, width: 1080, height: 660 })
    return await compositeLegendCard(shot.dataUrl, inf)
  } finally {
    if (highlightGraphic) runtime.aoiLayer.remove(highlightGraphic)
    target.layer.labelsVisible = prevLabelsVisible
    target.layer.minScale = prevMinScale
    target.layer.maxScale = prevMaxScale
    savedVisibility.forEach((vis, layer) => {
      layer.visible = vis
    })
  }
}


export interface IdentifiedFeatureInfo {
  layerName: string
  classLabel: string
  legendColor: string
  legendOutlineColor: string
  attributes: Array<{ key: string; value: string }>
}

export interface InlineInterferenceController {
  zoomIn: () => Promise<void>
  zoomOut: () => Promise<void>
  fitLayer: () => Promise<void>
  centerUgm: () => Promise<void>
  setIdentifyActive: (active: boolean) => void
  captureScreenshot: (infToStamp: InterferenceResult) => Promise<string>
  destroy: () => void
}

/**
 * Mounts an independent, live interactive ArcGIS MapView directly INSIDE an interference card
 * supporting pan/move, scroll/button zoom, full-layer framing, and click-to-identify attributes!
 */
export async function mountInlineInterferenceMap(
  container: HTMLDivElement,
  runtime: UgmMapRuntime,
  item: UgmQueueItem,
  inf: InterferenceResult,
  onIdentify: (info: IdentifiedFeatureInfo | null) => void
): Promise<InlineInterferenceController | null> {
  const target = runtime.operationalLayers.find((op) => op.id === inf.layerId)
  if (!target) return null
  if (!target.layer.loaded) {
    try {
      await target.layer.load()
    } catch {
      // continue
    }
  }

  const clonedLayer = new FeatureLayer({
    url: target.layer.url,
    layerId: target.layer.layerId,
    title: target.layer.title,
    opacity: typeof target.layer.opacity === 'number' ? target.layer.opacity : 0.85,
    renderer: (target.layer.renderer as any)?.clone
      ? (target.layer.renderer as any).clone()
      : target.layer.renderer,
    definitionExpression: target.layer.definitionExpression || undefined,
    outFields: ['*'],
    minScale: 0,
    maxScale: 0,
    labelsVisible: false,
    popupEnabled: false,
  })

  const ugmLayer = new GraphicsLayer({ id: 'inline-ugm-aoi', listMode: 'hide' })
  const geom = geojsonToArcGISGeometry(item.feature)
  ugmLayer.add(
    new Graphic({
      geometry: geom,
      symbol: geom.type === 'point' ? AOI_POINT_SYMBOL : AOI_POLY_SYMBOL,
    })
  )
  const refG = buildRefPointGraphic(item.feature, true)
  if (refG) ugmLayer.add(refG)

  const clonedBasemap =
    runtime.webMap.basemap && typeof (runtime.webMap.basemap as any).clone === 'function'
      ? (runtime.webMap.basemap as any).clone()
      : 'hybrid'

  const inlineMap = new EsriMap({
    basemap: clonedBasemap,
    layers: [clonedLayer, ugmLayer],
  })

  const inlineView = new MapView({
    container,
    map: inlineMap,
    popupEnabled: false,
    constraints: { snapToZoom: false },
    ui: { components: [] },
  })

  await inlineView.when()

  const centerUgm = async () => {
    try {
      if (geom.type === 'polygon' && geom.extent) {
        await inlineView.goTo(geom.extent.expand(2.3), { animate: false })
      } else if (geom.type === 'point') {
        await inlineView.goTo({ target: geom, zoom: 16.5 }, { animate: false })
      }
    } catch {
      // ignore
    }
  }

  await centerUgm()

  let identifyActive = true
  let clickHighlight: Graphic | null = null
  let fitHighlight: Graphic | null = null

  const clickHandle = inlineView.on('click', async (event) => {
    if (!identifyActive) return
    try {
      const toleranceMeters = Math.max(2, (inlineView.resolution || 1) * 6)
      const q = clonedLayer.createQuery()
      q.geometry = event.mapPoint
      q.distance = toleranceMeters
      q.units = 'meters'
      q.spatialRelationship = 'intersects'
      q.outFields = ['*']
      q.returnGeometry = true
      const res = await clonedLayer.queryFeatures(q)

      if (clickHighlight) {
        ugmLayer.remove(clickHighlight)
        clickHighlight = null
      }

      if (!res.features.length) {
        onIdentify(null)
        return
      }

      const feat = res.features[0]
      if (feat.geometry) {
        clickHighlight = new Graphic({
          geometry: feat.geometry,
          symbol:
            feat.geometry.type === 'polygon'
              ? new SimpleFillSymbol({
                  color: [34, 211, 238, 0.14],
                  outline: { color: [34, 211, 238, 1], width: 2.6 },
                })
              : new SimpleMarkerSymbol({
                  style: 'circle',
                  color: [34, 211, 238, 0.9],
                  size: 11,
                  outline: { color: [15, 23, 42, 1], width: 2 },
                }),
        })
        ugmLayer.add(clickHighlight)
      }

      const attrs = (feat.attributes || {}) as Record<string, unknown>
      const leg = resolveLegendFromRenderer(clonedLayer, attrs)
      const sum = summarizeAttributes(attrs, target.title, leg.legendLabel)
      const skipKeys = ['objectid', 'fid', 'gid', 'globalid', 'shape_length', 'shape_area', 'st_area', 'st_length']
      const allCleanAttrs = Object.entries(attrs)
        .filter(
          ([k, v]) =>
            v !== null &&
            v !== undefined &&
            String(v).trim() !== '' &&
            !skipKeys.some((s) => k.toLowerCase().includes(s))
        )
        .slice(0, 12)
        .map(([key, v]) => ({ key, value: String(v).trim() }))

      onIdentify({
        layerName: target.title,
        classLabel: sum.resolvedClassLabel || leg.legendLabel || target.title,
        legendColor: leg.legendColor,
        legendOutlineColor: leg.legendOutlineColor,
        attributes: allCleanAttrs,
      })
    } catch {
      onIdentify(null)
    }
  })

  return {
    zoomIn: async () => {
      const z = inlineView.zoom || 16
      await inlineView.goTo({ zoom: Math.min(20, z + 1.2) }, { animate: true })
    },
    zoomOut: async () => {
      const z = inlineView.zoom || 16
      await inlineView.goTo({ zoom: Math.max(8, z - 1.2) }, { animate: true })
    },
    centerUgm,
    fitLayer: async () => {
      try {
        if (fitHighlight) {
          ugmLayer.remove(fitHighlight)
          fitHighlight = null
        }
        const q = clonedLayer.createQuery()
        q.geometry = geom
        q.spatialRelationship = 'intersects'
        q.returnGeometry = true
        q.outFields = []
        const res = await clonedLayer.queryFeatures(q)
        const fGeom = res.features[0]?.geometry
        if (fGeom && fGeom.extent) {
          fitHighlight = new Graphic({
            geometry: fGeom,
            symbol: new SimpleFillSymbol({
              color: [34, 211, 238, 0.06],
              outline: { color: [34, 211, 238, 1], width: 2.6 },
            }),
          })
          ugmLayer.add(fitHighlight)
          const ext = geom.extent ? fGeom.extent.union(geom.extent) : fGeom.extent
          await inlineView.goTo(ext.expand(1.25), { animate: true })
          return
        }
      } catch {
        // fallback zoom out
      }
      const z = inlineView.zoom || 15
      await inlineView.goTo({ zoom: Math.max(9, z - 2.5) }, { animate: true })
    },
    setIdentifyActive: (active: boolean) => {
      identifyActive = active
      if (!active && clickHighlight) {
        ugmLayer.remove(clickHighlight)
        clickHighlight = null
      }
    },
    captureScreenshot: async (infToStamp: InterferenceResult) => {
      if (clickHighlight) {
        ugmLayer.remove(clickHighlight)
        clickHighlight = null
      }
      await waitForLayerRender(inlineView, clonedLayer)
      const shot = await inlineView.takeScreenshot({
        format: 'jpg',
        quality: 88,
        width: 1080,
        height: 660,
      })
      return await compositeLegendCard(shot.dataUrl, infToStamp)
    },
    destroy: () => {
      try {
        clickHandle.remove()
      } catch {
        // ignore
      }
      try {
        inlineView.destroy()
      } catch {
        // ignore
      }
    },
  }
}
