// 3D ride gate (`npm run qa:ride`).
//
// Builds the app with the QA oracle, serves it with `vite preview`, opens a ride link in
// headless Chromium (playwright-core, software WebGL) and passes only if the ride reaches
// street level with real content and behaves like a street:
//   - the ride tileset (public/ride.pmtiles from `npm run build:ride`) loads, 0 console/page errors;
//   - buildings are drawn and every one of them has a recorded height source;
//   - "© OpenStreetMap contributors" is visible;
//   - the scene is where the data says it is: this script reads two named streets straight
//     from the tileset (its own decoder and its own Web Mercator formulas, nothing shared
//     with the app), puts the rider at a vertex of each by its EPSG:4326 position, and
//     requires the drawn street of that name within 1 m and its name in the HUD; the scene
//     distance between the two vertices must equal the WGS 84 geodesic (Vincenty, 0.1%).
//     A scene scaled like Web Mercator (18% too long here) or shifted by a metre fails;
//   - pedalling for ten seconds moves the rider, and the distance in scene metres equals the
//     distance between the two EPSG:4326 positions the HUD reports (0.5%);
//   - a route laid along one of those streets is ridden by the autopilot without leaving it;
//   - holding the up arrow moves the bike; riding hard at walls never leaves the rider
//     overlapping one (it does not prove the rider is outside every building);
//   - the data-source view shows where the heights come from, with the shares the counts give;
//   - Esc returns to the map;
//   - one dropped tile request is retried and the ride still starts; when no tile can be
//     fetched at all, the ride says so and offers the way back to the map.
// Screenshots → scripts/qa/out/ride-overview.png, ride.png, ride-source.png. Exit 0 = green.
//
// Env:
//   QA_RIDE_START     `lng,lat[,bearing]` to ride from (default: the app's default start)
//   VITE_RIDE_URL     ride tileset URL (default public/ride.pmtiles)
//   VITE_BASEMAP_STYLE  as in qa:smoke; lets this gate run without public/basemap.pmtiles
//   QA_RIDE_ALONE=1   check the ride without any basemap: the 2D map under it gets an empty
//                     style (the ride draws nothing from the basemap)
//   QA_TIMEOUT_MS     how long to wait for the ride to reach street level (default 120000)
//   QA_CHROMIUM_PATH  use this Chromium binary instead of playwright-core's own
import { existsSync, mkdirSync, openSync, readSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { PMTiles } from 'pmtiles'
import { build, preview } from 'vite'
import { chromium } from 'playwright-core'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const outDir = join(root, 'scripts', 'qa', 'out')
const distDir = join(outDir, 'dist-ride')
const timeout = Number(process.env.QA_TIMEOUT_MS ?? 120000)
const port = 4181
mkdirSync(outDir, { recursive: true })

const rideFile = join(root, 'public', 'ride.pmtiles')
if (!process.env.VITE_RIDE_URL && !existsSync(rideFile)) {
  console.error('qa:ride FAIL · public/ride.pmtiles is missing: run `npm run build:ride`')
  process.exit(1)
}
if (process.env.QA_RIDE_ALONE === '1' && !process.env.VITE_BASEMAP_STYLE) {
  process.env.VITE_BASEMAP_STYLE = `data:application/json,${encodeURIComponent(JSON.stringify({ version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#e8e6df' } }] }))}`
}
if (!process.env.VITE_BASEMAP_STYLE && !process.env.VITE_BASEMAP_URL && (process.env.VITE_BASEMAP || 'own') === 'own' && !existsSync(join(root, 'public', 'basemap.pmtiles'))) {
  console.error('qa:ride FAIL · public/basemap.pmtiles is missing: run `npm run build:tiles`')
  console.error('  (or set QA_RIDE_ALONE=1 to check the ride without a basemap)')
  process.exit(1)
}
const label = process.env.VITE_RIDE_URL || `ride PMTiles ${(statSync(rideFile).size / 1e6).toFixed(1)} MB`

process.env.VITE_QA_ORACLE = '1'
await build({ root, logLevel: 'warn', build: { outDir: distDir, emptyOutDir: true, chunkSizeWarningLimit: 4000 } })
const server = await preview({ root, logLevel: 'warn', build: { outDir: distDir }, preview: { port, strictPort: true, host: '127.0.0.1' } })
const url = `http://127.0.0.1:${port}/#ride${process.env.QA_RIDE_START ? `=${process.env.QA_RIDE_START}` : ''}`

const browser = await chromium.launch({
  executablePath: process.env.QA_CHROMIUM_PATH || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})

const errors = []
const notes = []

// --- Ground truth, read from the tileset with nothing borrowed from the app -------------------
const Z = 15
const DEFAULT_START = [34.7791, 32.0722] // Habima Square; the app's default (src/lib/ride/config.ts)
const startLngLat = process.env.QA_RIDE_START ? process.env.QA_RIDE_START.split(',').slice(0, 2).map(Number) : DEFAULT_START
const CAR_KINDS = new Set(['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street'])

/** Web Mercator tile maths (EPSG:3857 tiling), written out here on purpose. */
const tileOf = ([lng, lat]) => {
  const n = 2 ** Z
  const y = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2
  return { x: Math.floor(((lng + 180) / 360) * n), y: Math.floor(y * n) }
}
const tileUnitToLngLat = (tile, extent, ux, uy) => {
  const n = 2 ** Z
  const lng = ((tile.x + ux / extent) / n) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + uy / extent)) / n))) * 180) / Math.PI
  return [lng, lat]
}

/** WGS 84 geodesic distance in metres (Vincenty's inverse formula). */
function geodesic([lng1, lat1], [lng2, lat2]) {
  const a = 6378137
  const f = 1 / 298.257223563
  const b = a * (1 - f)
  const rad = Math.PI / 180
  const U1 = Math.atan((1 - f) * Math.tan(lat1 * rad))
  const U2 = Math.atan((1 - f) * Math.tan(lat2 * rad))
  const L = (lng2 - lng1) * rad
  let lambda = L
  let sinS = 0
  let cosS = 1
  let sigma = 0
  let cos2A = 1
  let cos2Sm = 0
  for (let i = 0; i < 100; i++) {
    const sinL = Math.sin(lambda)
    const cosL = Math.cos(lambda)
    sinS = Math.hypot(Math.cos(U2) * sinL, Math.cos(U1) * Math.sin(U2) - Math.sin(U1) * Math.cos(U2) * cosL)
    if (sinS === 0) return 0
    cosS = Math.sin(U1) * Math.sin(U2) + Math.cos(U1) * Math.cos(U2) * cosL
    sigma = Math.atan2(sinS, cosS)
    const sinA = (Math.cos(U1) * Math.cos(U2) * sinL) / sinS
    cos2A = 1 - sinA * sinA
    cos2Sm = cos2A === 0 ? 0 : cosS - (2 * Math.sin(U1) * Math.sin(U2)) / cos2A
    const C = (f / 16) * cos2A * (4 + f * (4 - 3 * cos2A))
    const next = L + (1 - C) * f * sinA * (sigma + C * sinS * (cos2Sm + C * cosS * (-1 + 2 * cos2Sm * cos2Sm)))
    const done = Math.abs(next - lambda) < 1e-12
    lambda = next
    if (done) break
  }
  const u2 = (cos2A * (a * a - b * b)) / (b * b)
  const A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)))
  const B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)))
  const dS = B * sinS * (cos2Sm + (B / 4) * (cosS * (-1 + 2 * cos2Sm * cos2Sm) - (B / 6) * cos2Sm * (-3 + 4 * sinS * sinS) * (-3 + 4 * cos2Sm * cos2Sm)))
  return b * A * (sigma - dS)
}

/** Metres from a point to a polyline, both EPSG:4326, on a local tangent plane (fine over a few hundred metres). */
function offLine(p, line) {
  const k = Math.cos((p[1] * Math.PI) / 180)
  const m = 111320
  const xy = ([lng, lat]) => [(lng - p[0]) * m * k, (lat - p[1]) * m]
  let best = Infinity
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = xy(line[i])
    const [bx, by] = xy(line[i + 1])
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2
    const t = len2 ? Math.max(0, Math.min(1, (-ax * (bx - ax) - ay * (by - ay)) / len2)) : 0
    best = Math.min(best, Math.hypot(ax + t * (bx - ax), ay + t * (by - ay)))
  }
  return best
}

function openArchive() {
  if (process.env.VITE_RIDE_URL) return new PMTiles(process.env.VITE_RIDE_URL)
  const fd = openSync(rideFile, 'r')
  return new PMTiles({
    getKey: () => rideFile,
    async getBytes(offset, length) {
      const buf = Buffer.alloc(length)
      const read = readSync(fd, buf, 0, length, offset)
      return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + read) }
    },
  })
}

/**
 * The longest named street inside a tile: its name as the app shows it (Hebrew first), its
 * line and one vertex away from the tile's middle, all EPSG:4326. Null when the tile has none.
 */
async function namedStreet(archive, tile, avoid) {
  const resp = await archive.getZxy(Z, tile.x, tile.y)
  if (!resp) return null
  const layer = new VectorTile(new Pbf(new Uint8Array(resp.data))).layers.road
  if (!layer) return null
  let best = null
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i)
    const p = f.properties
    const name = p['name:he'] || p.name || p['name:en']
    if (f.type !== 2 || !name || name === avoid || !CAR_KINDS.has(p.kind) || (p.tunnel && p.tunnel !== 'no')) continue
    for (const part of f.loadGeometry()) {
      const inside = part.filter((q) => q.x > 100 && q.x < layer.extent - 100 && q.y > 100 && q.y < layer.extent - 100)
      if (inside.length < 2 || inside.length !== part.length) continue
      let units = 0
      for (let k = 0; k + 1 < part.length; k++) units += Math.hypot(part[k + 1].x - part[k].x, part[k + 1].y - part[k].y)
      if (best && units <= best.units) continue
      // The vertex furthest from the tile's middle: where a wrong scale shows most. Not an end
      // of the line when there is a choice: ends are usually junctions.
      const far = (part.length > 2 ? part.slice(1, -1) : part).reduce((a, q) => (Math.hypot(q.x - layer.extent / 2, q.y - layer.extent / 2) > Math.hypot(a.x - layer.extent / 2, a.y - layer.extent / 2) ? q : a))
      best = {
        units,
        name: String(name),
        line: part.map((q) => tileUnitToLngLat(tile, layer.extent, q.x, q.y)),
        vertex: tileUnitToLngLat(tile, layer.extent, far.x, far.y),
      }
    }
  }
  return best
}

const archive = openArchive()
const centre = tileOf(startLngLat)
const probes = []
const first = await namedStreet(archive, centre, null)
if (first) probes.push(first)
for (const [dx, dy] of [[1, 0], [0, -1], [-1, 0], [0, 1]]) {
  const next = await namedStreet(archive, { x: centre.x + dx, y: centre.y + dy }, first?.name ?? null)
  if (next) {
    probes.push(next)
    break
  }
}
if (probes.length < 2) errors.push(`ground truth: found ${probes.length} named streets in the tiles around the start, need 2`)

const R = 6371008.8
let d0Tiles = 1
const haversine = ([lng1, lat1], [lng2, lat2]) => {
  const r = Math.PI / 180
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`)
  })
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(`http ${res.status()}: ${res.url()}`)
  })
  const shoot = (name) => page.screenshot({ path: join(outDir, name), timeout: 120000 }).catch((e) => errors.push(`screenshot ${name}: ${e.message}`))
  // Read the engine's state directly: the cached HUD only refreshes on rendered frames.
  const hud = () => page.evaluate(() => window.__ride?.engine.hud() ?? null)
  const debug = () => page.evaluate(() => window.__ride.engine.debug())

  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__ride !== undefined, null, { timeout: 30000 }).catch(() => errors.push('ride: the ride view never mounted'))
  // The overview: the city from above while the surrounding tiles arrive.
  await page.waitForFunction(() => window.__ride.engine.debug().tilesLoaded >= 3 || window.__ride.hud?.phase === 'error', null, { timeout }).catch(() => {})
  await shoot('ride-overview.png')
  const riding = await page
    .waitForFunction(() => ['riding', 'error'].includes(window.__ride?.hud?.phase), null, { timeout })
    .then(() => true, () => false)
  const first = await hud()
  if (!riding || first?.phase !== 'riding') {
    errors.push(`ride: did not reach street level within ${timeout} ms (phase ${first?.phase ?? 'none'}, ${first?.error ?? 'no error reported'})`)
  } else {
    // Shadows cost seconds per frame in software WebGL; the checks below do not need them.
    await page.evaluate(() => window.__ride.engine.setShadows(false))
    await page.waitForFunction(() => window.__ride.hud.pending === 0, null, { timeout }).catch(() => errors.push('ride: tiles still pending'))
    await page.waitForTimeout(1500)
    const h = await hud()
    const d = await debug()
    const buildings = h.buildings
    const sourced = h.heights.height + h.heights.levels + h.heights.assumed
    if (sourced !== buildings) errors.push(`heights: ${buildings} buildings drawn but ${sourced} have a recorded height source`)
    d0Tiles = d.tilesLoaded
    notes.push(`${d.tilesLoaded} tiles, ${buildings} buildings (height tag ${h.heights.height}, levels tag ${h.heights.levels}, assumed ${h.heights.assumed}), ${h.treesMapped} mapped trees, ${d.triangles} triangles in ${d.drawCalls} draw calls`)
    if (d.tilesLoaded < 1) errors.push('ride: no tile loaded')
    if (buildings < 50) errors.push(`ride: only ${buildings} buildings around the start`)
    if (d.triangles < 20000) errors.push(`ride: only ${d.triangles} triangles drawn`)
    if (!h.street) errors.push('ride: no street found under the rider')
    const streetText = await page.textContent('[data-testid=ride-street]')
    notes.push(`street at the start: ${streetText}${h.street?.cross ? ` / ${h.street.cross}` : ''}${h.place ? ` (${h.place})` : ''}`)
    const attribution = await page.evaluate(() => {
      const el = document.querySelector('.ride-attribution')
      return el ? { text: el.textContent ?? '', visible: el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) } : null
    })
    if (!attribution?.visible || !attribution.text.includes('© OpenStreetMap contributors')) {
      errors.push(`attribution: '© OpenStreetMap contributors' not visible in the ride (${JSON.stringify(attribution)})`)
    }
    await shoot('ride.png')
    const png = statSync(join(outDir, 'ride.png')).size
    if (png < 40000) errors.push(`ride: the frame looks blank (${png} byte screenshot)`)

    // A scene metre is a ground metre: ride 10 s and compare the two measures of the same move.
    const before = { hud: h, bike: d.bike }
    await page.evaluate(() => window.__ride.engine.simulate(10, { throttle: 1, brake: 0, steer: 0 }))
    const after = { hud: await hud(), bike: (await debug()).bike }
    const scene = Math.hypot(after.bike.x - before.bike.x, after.bike.z - before.bike.z)
    const ground = haversine(before.hud.position, after.hud.position)
    notes.push(`10 s of pedalling: ${scene.toFixed(2)} m in the scene, ${ground.toFixed(2)} m between the reported coordinates`)
    if (scene < 3) errors.push(`ride: pedalling for 10 s moved the rider ${scene.toFixed(2)} m`)
    else if (Math.abs(scene - ground) / ground > 0.005) errors.push(`scale: scene ${scene.toFixed(2)} m vs ground ${ground.toFixed(2)} m`)

    // The scene is where the data says it is (see the header): two streets read from the tileset.
    const placed = []
    for (const probe of probes) {
      const got = await page.evaluate(({ vertex, name }) => {
        const e = window.__ride.engine
        e.teleport(vertex, 0)
        const b = e.debug().bike
        let nearest = Infinity
        for (const road of e.world.roadsNear(b.x, b.z, 5)) {
          if (road.name !== name) continue
          for (let i = 0; i + 3 < road.pts.length; i += 2) {
            const ax = road.pts[i], az = road.pts[i + 1], bx = road.pts[i + 2], bz = road.pts[i + 3]
            const len2 = (bx - ax) ** 2 + (bz - az) ** 2
            const t = len2 ? Math.max(0, Math.min(1, ((b.x - ax) * (bx - ax) + (b.z - az) * (bz - az)) / len2)) : 0
            nearest = Math.min(nearest, Math.hypot(b.x - ax - t * (bx - ax), b.z - az - t * (bz - az)))
          }
        }
        const street = e.hud().street
        return { bike: b, nearest, shown: [street?.name ?? null, street?.cross ?? null] }
      }, probe)
      placed.push(got.bike)
      if (!(got.nearest <= 1)) errors.push(`placement: "${probe.name}" is ${Number.isFinite(got.nearest) ? `${got.nearest.toFixed(2)} m` : 'not drawn within 5 m'} from where the tileset puts it (${probe.vertex.map((v) => v.toFixed(6)).join(', ')})`)
      // At a junction the street may be the cross street of the pair; it must be one of the two.
      if (!got.shown.includes(probe.name)) errors.push(`street name: the HUD shows "${got.shown[0]}" / "${got.shown[1]}" on "${probe.name}"`)
    }
    if (placed.length === 2) {
      const sceneGap = Math.hypot(placed[1].x - placed[0].x, placed[1].z - placed[0].z)
      const groundGap = geodesic(probes[0].vertex, probes[1].vertex)
      notes.push(`placement: "${probes[0].name}" and "${probes[1].name}" drawn within 1 m of the tileset; ${sceneGap.toFixed(2)} m apart in the scene, ${groundGap.toFixed(2)} m on the WGS 84 ellipsoid`)
      if (Math.abs(sceneGap - groundGap) / groundGap > 0.001) errors.push(`scale: two streets are ${sceneGap.toFixed(2)} m apart in the scene and ${groundGap.toFixed(2)} m on the ground`)
    }

    // A route along the first street: the autopilot rides it and stays on it.
    if (probes.length) {
      const line = probes[0].line
      const ridden = await page.evaluate((coordinates) => {
        const e = window.__ride.engine
        e.setRoute([{ coordinates, infra: null }])
        e.teleport(coordinates[0], 0)
        e.setAutopilot(true)
        const track = []
        for (let k = 0; k < 15; k++) {
          e.simulate(1, { throttle: 0, brake: 0, steer: 0 })
          track.push(e.hud().position)
        }
        const out = { hasRoute: e.hud().hasRoute, progress: e.hud().routeProgress, track }
        e.setRoute([])
        return out
      }, line)
      const off = Math.max(...ridden.track.map((p) => offLine(p, line)))
      const went = geodesic(line[0], ridden.track[ridden.track.length - 1])
      notes.push(`route: autopilot covered ${Math.round(ridden.progress * 100)}% of ${probes[0].name}, at most ${off.toFixed(2)} m off the line`)
      if (!ridden.hasRoute) errors.push('route: the ride did not take the route')
      if (!(ridden.progress > 0.05) || went < 5) errors.push(`route: the autopilot did not ride (progress ${ridden.progress}, ${went.toFixed(1)} m from the start)`)
      if (off > 1.5) errors.push(`route: the autopilot left the route by ${off.toFixed(2)} m`)
    }
    await page.evaluate((p) => window.__ride.engine.teleport(p, 0), h.position)

    // The real input path: hold the up arrow and the bike must pick up speed.
    await page.evaluate(() => window.__ride.engine.teleport(window.__ride.engine.hud().position, window.__ride.engine.hud().bearing))
    await page.keyboard.down('ArrowUp')
    const moving = await page.waitForFunction(() => window.__ride.engine.debug().bike.speed > 0.5, null, { timeout: 30000 }).then(() => true, () => false)
    await page.keyboard.up('ArrowUp')
    if (!moving) errors.push('input: holding the up arrow did not move the bike')

    // Walls hold: ride hard in eight directions and never end up inside a building.
    const inside = await page.evaluate(() => {
      const e = window.__ride.engine
      let worst = 0
      const p = e.hud().position
      for (let k = 0; k < 8; k++) {
        e.teleport(p, k * 45)
        e.simulate(12, { throttle: 1, brake: 0, steer: 0 })
        const a = e.debug().bike
        // After the run the rider must still be clear of every wall by its radius.
        const free = e.world.collide(a.x, a.z, 0.44)
        worst = Math.max(worst, Math.hypot(free.x - a.x, free.z - a.z))
      }
      e.teleport(p, 0)
      return worst
    })
    if (inside > 0.05) errors.push(`collision: the rider ended ${inside.toFixed(2)} m inside a wall`)

    // Data-source view.
    await page.click('[data-testid=ride-source]')
    await page.waitForSelector('[data-testid=ride-legend]', { timeout: 10000 }).catch(() => errors.push('source view: no legend'))
    const legend = (await page.textContent('[data-testid=ride-legend]').catch(() => '')) ?? ''
    const shares = [...legend.matchAll(/(\d+)%/g)].map((m) => Number(m[1]))
    const hs = (await hud()).heights
    const all = hs.height + hs.levels + hs.assumed
    const expected = [hs.height, hs.levels, hs.assumed].map((n) => Math.round((100 * n) / all))
    notes.push(`source view: ${shares.join('% / ')}%`)
    if (JSON.stringify(shares) !== JSON.stringify(expected)) errors.push(`source view: the legend shows ${JSON.stringify(shares)}%, the buildings drawn give ${JSON.stringify(expected)}%`)
    await page.waitForTimeout(1200)
    await shoot('ride-source.png')

    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid=ride]', { state: 'detached', timeout: 10000 }).catch(() => errors.push('exit: Esc did not close the ride'))
    if (!(await page.$('[data-testid=ride-open]'))) errors.push('exit: the map has no ride button after closing')
  }
  await page.close()

  // A dropped request: the third request to the tileset is aborted once. The tile it was for
  // must be fetched again and the ride must start with every tile around it.
  {
    const lossy = await browser.newPage({ viewport: { width: 800, height: 600 } })
    const pageErrors = []
    lossy.on('pageerror', (err) => pageErrors.push(err.message))
    let seen = 0
    await lossy.route('**/*.pmtiles*', (route) => (/ride/.test(route.request().url()) && ++seen === 3 ? route.abort() : route.continue()))
    await lossy.goto(url, { waitUntil: 'domcontentloaded' })
    const ok = await lossy
      .waitForFunction(() => ['riding', 'error'].includes(window.__ride?.hud?.phase) && window.__ride.engine.hud().pending === 0, null, { timeout })
      .then(() => true, () => false)
    const state = ok ? await lossy.evaluate(() => ({ phase: window.__ride.hud.phase, ...window.__ride.engine.debug() })) : null
    if (seen < 3) errors.push(`retry: only ${seen} tileset requests were made, none dropped`)
    else if (!ok || state.phase !== 'riding') errors.push(`retry: after one dropped request the ride ended in ${state?.phase ?? 'a timeout'}`)
    else if (state.tilesFailed !== 0 || state.tilesLoaded < d0Tiles) errors.push(`retry: after one dropped request ${state.tilesLoaded} of ${d0Tiles} tiles loaded, ${state.tilesFailed} failed`)
    else notes.push(`retry: one dropped request, ${state.tilesLoaded} of ${d0Tiles} tiles loaded after the retry`)
    if (pageErrors.length) errors.push(`retry: ${pageErrors.join('; ')}`)
    await lossy.close()
  }

  // No tile can be fetched at all (the header still can): the ride must say so and offer the map.
  {
    const dead = await browser.newPage({ viewport: { width: 800, height: 600 } })
    let seen = 0
    await dead.route('**/*.pmtiles*', (route) => (/ride/.test(route.request().url()) && ++seen > 1 ? route.abort() : route.continue()))
    await dead.goto(url, { waitUntil: 'domcontentloaded' })
    const shown = await dead.waitForSelector('[data-testid=ride-error]', { timeout: 60000 }).then(() => true, () => false)
    if (!shown) errors.push('failure: with every tile request failing, the ride showed no error within 60 s')
    else {
      await dead.click('[data-testid=ride-error] button')
      await dead.waitForSelector('[data-testid=ride]', { state: 'detached', timeout: 10000 }).catch(() => errors.push('failure: the error screen did not lead back to the map'))
      notes.push('failure: with every tile request failing, the ride reported it and returned to the map')
    }
    await dead.close()
  }
} finally {
  await browser.close()
  await new Promise((resolve) => server.httpServer.close(resolve))
}

for (const n of notes) console.log(`qa:ride ${n}`)
if (errors.length) {
  console.error(`qa:ride FAIL · ${label}`)
  for (const e of errors) console.error(`  ${e}`)
  process.exit(1)
}
console.log(`qa:ride PASS · ${label} · screenshots in scripts/qa/out/`)
