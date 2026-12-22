// 3D ride gate (`npm run qa:ride`).
//
// Builds the app with the QA oracle, serves it with `vite preview`, opens a ride link in
// headless Chromium (playwright-core, software WebGL) and passes only if the ride reaches
// street level with real content and behaves like a street:
//   - the ride tileset (public/ride.pmtiles from `npm run build:ride`) loads, 0 console/page errors;
//   - buildings are drawn and every one of them has a recorded height source;
//   - the HUD names the street under the rider, and "© OpenStreetMap contributors" is visible;
//   - pedalling for ten seconds moves the rider, and the distance in scene metres equals the
//     distance between the two EPSG:4326 positions the HUD reports (independent haversine,
//     0.5% tolerance), i.e. a scene metre is a ground metre;
//   - holding the up arrow moves the bike; riding into walls never puts the rider inside one;
//   - the data-source view shows where the heights come from and its shares add to 100%;
//   - Esc returns to the map.
// Screenshots → scripts/qa/out/ride-overview.png, ride.png, ride-source.png. Exit 0 = green.
//
// Env:
//   QA_RIDE_START     `lng,lat[,bearing]` to ride from (default: the app's default start)
//   VITE_RIDE_URL     ride tileset URL (default public/ride.pmtiles)
//   VITE_BASEMAP_STYLE  as in qa:smoke; lets this gate run without public/basemap.pmtiles
//   QA_TIMEOUT_MS     how long to wait for the ride to reach street level (default 120000)
//   QA_CHROMIUM_PATH  use this Chromium binary instead of playwright-core's own
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
if (!process.env.VITE_BASEMAP_STYLE && !process.env.VITE_BASEMAP_URL && (process.env.VITE_BASEMAP || 'own') === 'own' && !existsSync(join(root, 'public', 'basemap.pmtiles'))) {
  console.error('qa:ride FAIL · public/basemap.pmtiles is missing: run `npm run build:tiles`')
  console.error('  (or set VITE_BASEMAP_STYLE to any keyless style to check the ride alone)')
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
const R = 6371008.8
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
    const buildings = h.heights.height + h.heights.levels + h.heights.assumed
    notes.push(`${d.tilesLoaded} tiles, ${buildings} buildings (height tag ${h.heights.height}, levels tag ${h.heights.levels}, assumed ${h.heights.assumed}), ${h.treesMapped} mapped trees, ${d.triangles} triangles in ${d.drawCalls} draw calls`)
    if (d.tilesLoaded < 1) errors.push('ride: no tile loaded')
    if (buildings < 50) errors.push(`ride: only ${buildings} buildings around the start`)
    if (d.triangles < 20000) errors.push(`ride: only ${d.triangles} triangles drawn`)
    if (!h.street) errors.push('ride: no street found under the rider')
    const streetText = await page.textContent('[data-testid=ride-street]')
    notes.push(`street: ${streetText}${h.street?.cross ? ` / ${h.street.cross}` : ''}${h.place ? ` (${h.place})` : ''}`)
    if (!streetText?.trim()) errors.push('ride: the HUD shows no street name')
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
    const sum = shares.reduce((a, b) => a + b, 0)
    notes.push(`source view: ${shares.join('% / ')}%`)
    if (shares.length !== 3 || sum < 99 || sum > 101) errors.push(`source view: shares ${JSON.stringify(shares)} do not add to 100`)
    await page.waitForTimeout(1200)
    await shoot('ride-source.png')

    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-testid=ride]', { state: 'detached', timeout: 10000 }).catch(() => errors.push('exit: Esc did not close the ride'))
    if (!(await page.$('[data-testid=ride-open]'))) errors.push('exit: the map has no ride button after closing')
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
