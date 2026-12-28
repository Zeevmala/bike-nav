/** Decode one ride tile (Mapbox Vector Tile bytes) into plain features in tile units. */
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import type { Pt } from './geom.ts'
import { RIDE_LAYERS, type Props, type RideLayer } from './schema.ts'

export interface RawFeature {
  /** OSM-derived id when the tile has one, else 0. */
  id: number
  /** 1 point, 2 line, 3 polygon. */
  type: 1 | 2 | 3
  props: Props
  /** Points: one part per point. Lines: one part per line. Polygons: rings in tile order. */
  geom: Pt[][]
}

export interface RawTile {
  extent: number
  layers: Partial<Record<RideLayer, RawFeature[]>>
}

export function decodeTile(bytes: ArrayBuffer | Uint8Array): RawTile {
  const vt = new VectorTile(new Pbf(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)))
  const out: RawTile = { extent: 4096, layers: {} }
  for (const name of RIDE_LAYERS) {
    const layer = vt.layers[name]
    if (!layer) continue
    out.extent = layer.extent
    const features: RawFeature[] = []
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i)
      if (f.type !== 1 && f.type !== 2 && f.type !== 3) continue
      const props = f.properties as Props
      const id = Number(props.id ?? f.id ?? 0)
      features.push({
        id: Number.isFinite(id) ? id : 0,
        type: f.type,
        props,
        geom: f.loadGeometry().map((part) => part.map((p): Pt => [p.x, p.y])),
      })
    }
    out.layers[name] = features
  }
  return out
}
