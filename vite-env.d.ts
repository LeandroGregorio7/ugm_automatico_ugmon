/// <reference types="vite/client" />

declare module 'shpjs' {
  interface ShpFeatureCollection {
    type: 'FeatureCollection'
    features: Array<{
      type: 'Feature'
      properties: Record<string, unknown>
      geometry: { type: string; coordinates: unknown }
    }>
  }
  export default function shp(data: ArrayBuffer | string): Promise<ShpFeatureCollection | ShpFeatureCollection[]>
}
