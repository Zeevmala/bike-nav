/**
 * `node --experimental-strip-types scripts/overlay/measure-overlay.ts <bike-overlay.pmtiles>`:
 * km of overlay line per `class` × `side`, measured from the archive's max-zoom (z14) tiles
 * with each tile's geometry clipped to the tile square (src/lib/tileLength.ts), so tile
 * buffers are not double-counted. Prints `key=value` lines that pipeline/build_overlay.sh
 * appends to pipeline/BUILD_INFO.overlay. Exits 1 when the archive has no `bike` features.
 */
import { open } from 'node:fs/promises'
import { PMTiles, type RangeResponse, type Source } from 'pmtiles'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { addKm, formatKmTable, tileLinesKm, tileRange, type KmTable } from '../../src/lib/tileLength.ts'

const path = process.argv[2]
if (!path) {
  console.error('usage: measure-overlay.ts <bike-overlay.pmtiles>')
  process.exit(2)
}

const fh = await open(path, 'r')
const source: Source = {
  getKey: () => path,
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const buf = Buffer.alloc(length)
    const { bytesRead } = await fh.read(buf, 0, length, offset)
    const data = buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead)
    return { data }
  },
}

const archive = new PMTiles(source)
const header = await archive.getHeader()
const z = header.maxZoom
const range = tileRange(z, [header.minLon, header.minLat, header.maxLon, header.maxLat])
const table: KmTable = {}
let features = 0
let tiles = 0
for (let x = range.minX; x <= range.maxX; x++) {
  for (let y = range.minY; y <= range.maxY; y++) {
    const resp = await archive.getZxy(z, x, y)
    if (!resp) continue
    tiles++
    const layer = new VectorTile(new Pbf(new Uint8Array(resp.data))).layers.bike
    if (!layer) continue
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i)
      if (f.type !== 2) continue // lines only
      features++
      const km = tileLinesKm(z, x, y, f.extent, f.loadGeometry())
      addKm(table, String(f.properties.class ?? '?'), String(f.properties.side ?? '?'), km)
    }
  }
}
await fh.close()

console.log(`measured_zoom=${z}`)
console.log(`measured_tiles=${tiles}`)
console.log(`measured_features=${features}`)
for (const line of formatKmTable(table)) console.log(line)
if (features === 0) {
  console.error('no `bike` line features in the overlay archive')
  process.exit(1)
}
