/**
 * `node --experimental-strip-types scripts/ride/measure-ride.ts <ride.pmtiles>`: what the ride
 * tileset holds, measured by running every tile through the same builder the browser uses
 * (src/lib/ride/tileScene.ts). Prints `key=value` lines that pipeline/build_ride.sh appends to
 * pipeline/BUILD_INFO.ride: tiles, buildings and where their heights come from (mapped
 * height, mapped levels, assumed), km of drawn ways, mapped and rule-placed trees, triangles
 * (surfaces, and the instanced models the browser draws on top of them) and build time.
 * Exits 1 when the archive has no buildings, no roads or, for this coastal region, no sea.
 */
import { open } from 'node:fs/promises'
import { PMTiles, type RangeResponse, type Source } from 'pmtiles'
import { decodeTile } from '../../src/lib/ride/decode.ts'
import { makeFrame } from '../../src/lib/ride/frame.ts'
import { RIDE_LAYERS, RIDE_SCHEMA, RIDE_ZOOM } from '../../src/lib/ride/schema.ts'
import { buildTileScene, INSTANCE_KINDS, INSTANCE_STRIDE } from '../../src/lib/ride/tileScene.ts'
import { modelFor } from '../../src/ride/models.ts'
import { LAUNCH_REGION } from '../../src/lib/region.ts'
import { tileRange } from '../../src/lib/tileLength.ts'

const path = process.argv[2]
if (!path) {
  console.error('usage: measure-ride.ts <ride.pmtiles>')
  process.exit(2)
}

const fh = await open(path, 'r')
const source: Source = {
  getKey: () => path,
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const buf = Buffer.alloc(length)
    const { bytesRead } = await fh.read(buf, 0, length, offset)
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead) }
  },
}

const archive = new PMTiles(source)
const header = await archive.getHeader()
if (header.maxZoom !== RIDE_ZOOM || header.minZoom !== RIDE_ZOOM) {
  console.error(`expected a single-zoom z${RIDE_ZOOM} archive, got z${header.minZoom}-${header.maxZoom}`)
  process.exit(1)
}
const meta = (await archive.getMetadata()) as { name?: unknown } | null
if (meta?.name !== RIDE_SCHEMA) {
  console.error(`expected tiles of schema "${RIDE_SCHEMA}", got "${String(meta?.name)}"`)
  process.exit(1)
}
/** Triangles of each instanced model, from the geometry the browser draws. */
const modelTriangles = Object.fromEntries(INSTANCE_KINDS.map((k) => {
  const g = modelFor(k)
  return [k, (g.index ? g.index.count : g.getAttribute('position').count) / 3]
}))
const frame = makeFrame(LAUNCH_REGION.center)
const range = tileRange(RIDE_ZOOM, [header.minLon, header.minLat, header.maxLon, header.maxLat])
const features: Record<string, number> = Object.fromEntries(RIDE_LAYERS.map((l) => [l, 0]))
const total = { tiles: 0, buildings: 0, height: 0, levels: 0, assumed: 0, roadKm: 0, treesMapped: 0, treesDecor: 0, triangles: 0, modelTriangles: 0, ms: 0, worstMs: 0, worstTriangles: 0, worstWithModels: 0 }
for (let x = range.minX; x <= range.maxX; x++) {
  for (let y = range.minY; y <= range.maxY; y++) {
    const resp = await archive.getZxy(RIDE_ZOOM, x, y)
    if (!resp) continue
    total.tiles++
    const t0 = performance.now()
    const raw = decodeTile(resp.data)
    const scene = buildTileScene(raw, { z: RIDE_ZOOM, x, y }, frame)
    const ms = performance.now() - t0
    for (const l of RIDE_LAYERS) features[l] += raw.layers[l]?.length ?? 0
    total.buildings += scene.stats.buildings
    total.height += scene.stats.heights.height
    total.levels += scene.stats.heights.levels
    total.assumed += scene.stats.heights.assumed
    total.roadKm += scene.stats.roadKm
    total.treesMapped += scene.stats.treesMapped
    total.treesDecor += scene.stats.treesDecor
    total.triangles += scene.stats.triangles
    let models = 0
    for (const k of INSTANCE_KINDS) models += (scene.instances[k].length / INSTANCE_STRIDE) * modelTriangles[k]
    total.modelTriangles += models
    total.worstWithModels = Math.max(total.worstWithModels, scene.stats.triangles + models)
    total.ms += ms
    total.worstMs = Math.max(total.worstMs, ms)
    total.worstTriangles = Math.max(total.worstTriangles, scene.stats.triangles)
  }
}
await fh.close()

const pct = (n: number) => (total.buildings ? ((100 * n) / total.buildings).toFixed(1) : '0.0')
console.log(`measured_zoom=${RIDE_ZOOM}`)
console.log(`measured_tiles=${total.tiles}`)
for (const l of RIDE_LAYERS) console.log(`features.${l}=${features[l]}`)
// A building cut by a tile edge is counted once per tile it touches.
console.log(`building_pieces=${total.buildings}`)
console.log(`height_from_height_tag=${total.height} (${pct(total.height)}%)`)
console.log(`height_from_levels_tag=${total.levels} (${pct(total.levels)}%)`)
console.log(`height_assumed=${total.assumed} (${pct(total.assumed)}%)`)
console.log(`drawn_ways_km=${total.roadKm.toFixed(1)}`)
console.log(`trees_mapped=${total.treesMapped}`)
console.log(`trees_rule_placed=${total.treesDecor}`)
// Surfaces (walls, roofs, ground) and, separately, the instanced models drawn on them: trees
// are most of what the GPU draws, so a figure without them understates the cost.
console.log(`triangles_surfaces=${total.triangles}`)
console.log(`triangles_models=${total.modelTriangles}`)
console.log(`worst_tile_triangles_surfaces=${total.worstTriangles}`)
console.log(`worst_tile_triangles_with_models=${total.worstWithModels}`)
console.log(`build_ms_total=${total.ms.toFixed(0)}`)
console.log(`build_ms_worst_tile=${total.worstMs.toFixed(0)}`)
if (total.buildings === 0 || total.roadKm === 0) {
  console.error('measure-ride: the archive has no buildings or no roads')
  process.exit(1)
}
// The launch region is on the coast: tiles without sea mean the water polygons did not load.
if (features.sea === 0) {
  console.error('measure-ride: the archive has no sea polygons; check the water polygons source')
  process.exit(1)
}
