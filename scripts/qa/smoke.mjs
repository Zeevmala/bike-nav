// Render smoke gate (`npm run qa:smoke`).
//
// Builds the app with the QA oracle enabled, serves it with `vite preview`, loads it in
// headless Chromium (playwright-core) and passes only if the MapLibre `load` event fires
// with zero console errors and zero page errors. Always writes a screenshot to
// scripts/qa/out/. Exit 0 = green.
//
// With our own basemap (the default) it also requires the PMTiles source to have rendered
// features, so a blank map with a silently empty source cannot pass, and the same for the
// bike overlay (public/bike-overlay.pmtiles). It then zooms onto a one-sided painted lane,
// checks by hit-testing that it is drawn offset to its tagged side of the way, and writes a
// second screenshot (lane.png). The © OpenStreetMap attribution must be visible.
//
// Env:
//   VITE_BASEMAP        'own' (default: public/basemap.pmtiles from pipeline/build_tiles.sh)
//                       or 'openfreemap' (dev fallback)
//   VITE_BASEMAP_STYLE  override the basemap style URL (e.g. a 404 to prove the gate fails)
//   VITE_BIKE_OVERLAY_URL  overlay URL, or 'off' to skip the overlay checks
//   QA_TIMEOUT_MS       how long to wait for the map `load` event (default 45000)
//   QA_CHROMIUM_PATH    use this Chromium binary instead of playwright-core's own
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { chromium } from 'playwright-core'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const outDir = join(root, 'scripts', 'qa', 'out')
const distDir = join(outDir, 'dist')
const shot = join(outDir, 'smoke.png')
const laneShot = join(outDir, 'lane.png')
const timeout = Number(process.env.QA_TIMEOUT_MS ?? 45000)
const port = 4179

mkdirSync(outDir, { recursive: true })

const ownBasemap = !process.env.VITE_BASEMAP_STYLE && (process.env.VITE_BASEMAP || 'own') === 'own'
const pmtiles = join(root, 'public', 'basemap.pmtiles')
let basemapLabel = process.env.VITE_BASEMAP_STYLE || process.env.VITE_BASEMAP || 'own'
if (ownBasemap && !process.env.VITE_BASEMAP_URL) {
  if (!existsSync(pmtiles)) {
    console.error('qa:smoke FAIL · public/basemap.pmtiles is missing: run `npm run build:tiles`')
    console.error('  (or VITE_BASEMAP=openfreemap npm run qa:smoke for the dev fallback)')
    process.exit(1)
  }
  basemapLabel = `own PMTiles ${(statSync(pmtiles).size / 1e6).toFixed(1)} MB`
}
const overlayOn = ownBasemap && process.env.VITE_BIKE_OVERLAY_URL !== 'off'
const overlayFile = join(root, 'public', 'bike-overlay.pmtiles')
if (overlayOn && !process.env.VITE_BIKE_OVERLAY_URL) {
  if (!existsSync(overlayFile)) {
    console.error('qa:smoke FAIL · public/bike-overlay.pmtiles is missing: run `npm run build:overlay`')
    console.error('  (or VITE_BIKE_OVERLAY_URL=off npm run qa:smoke to check the basemap alone)')
    process.exit(1)
  }
  basemapLabel += ` + overlay ${(statSync(overlayFile).size / 1e6).toFixed(2)} MB`
}

process.env.VITE_QA_ORACLE = '1'
await build({ root, logLevel: 'warn', build: { outDir: distDir, emptyOutDir: true } })

const server = await preview({
  root,
  logLevel: 'warn',
  build: { outDir: distDir },
  preview: { port, strictPort: true, host: '127.0.0.1' },
})
const url = `http://127.0.0.1:${port}/`

const browser = await chromium.launch({
  executablePath: process.env.QA_CHROMIUM_PATH || undefined,
  // Software WebGL so MapLibre renders on GPU-less CI runners.
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})

const errors = []
let loaded = false
let shotTaken = false
// Resolves on the first error so a broken style fails fast instead of waiting out the timeout.
let onFirstError
const firstError = new Promise((resolve) => (onFirstError = resolve))
const fail = (msg) => {
  errors.push(msg)
  onFirstError()
}
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.on('console', (msg) => {
    if (msg.type() === 'error') fail(`console: ${msg.text()}`)
  })
  page.on('pageerror', (err) => fail(`pageerror: ${err.message}`))
  // Name the URL behind a failed fetch (the console line alone does not say which).
  page.on('response', (res) => {
    if (res.status() >= 400) errors.push(`http ${res.status()}: ${res.url()}`)
  })

  await page.goto(url, { waitUntil: 'domcontentloaded' })
  try {
    loaded = await Promise.race([
      page
        .waitForFunction(() => window.__map?.loaded === true, null, { timeout })
        .then(() => true),
      firstError.then(() => false),
    ])
    if (!loaded) throw new Error('error before load')
    // Let the first frame of tiles settle so the screenshot is meaningful and late
    // errors (tile/glyph/sprite fetches) are caught.
    await page
      .waitForFunction(() => window.__map?.map.areTilesLoaded(), null, { timeout: 15000 })
      .catch(() => errors.push('tiles: not all tiles loaded within 15 s'))
    if (ownBasemap) {
      const n = await page.evaluate(
        () => window.__map.map.queryRenderedFeatures().filter((f) => f.source === 'basemap').length,
      )
      if (n === 0) errors.push('basemap: PMTiles source rendered 0 features')
      else console.log(`qa:smoke basemap rendered ${n} features`)
    }
    const attribution = await page.evaluate(() => {
      const el = document.querySelector('.maplibregl-ctrl-attrib')
      if (!el) return null
      const r = el.getBoundingClientRect()
      const visible = r.width > 0 && r.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      return { text: el.textContent ?? '', visible }
    })
    if (!attribution?.visible || !attribution.text.includes('© OpenStreetMap contributors')) {
      errors.push(`attribution: '© OpenStreetMap contributors' not visible (${JSON.stringify(attribution)})`)
    }
    if (overlayOn) {
      const n = await page.evaluate(
        () => window.__map.map.queryRenderedFeatures().filter((f) => f.source === 'bike-overlay').length,
      )
      if (n === 0) errors.push('overlay: bike-overlay source rendered 0 features')
      else console.log(`qa:smoke bike overlay rendered ${n} features`)
      await page.screenshot({ path: shot })
      shotTaken = true
      await checkLaneSide(page)
    }
  } catch {
    if (errors.length === 0) {
      errors.push(`map: MapLibre 'load' event did not fire within ${timeout} ms`)
    } else {
      errors.push("map: errors before MapLibre 'load' event")
    }
  }
  if (!shotTaken) await page.screenshot({ path: shot })
} finally {
  await browser.close()
  await new Promise((resolve) => server.httpServer.close(resolve))
}

/**
 * Zoom onto a one-sided painted lane and hit-test across it: the overlay must be drawn on the
 * tagged side of the OSM way direction (MapLibre's positive line-offset = right of the line).
 */
async function checkLaneSide(page) {
  const pick = await page.evaluate(() => {
    const map = window.__map.map
    const lanes = map
      .queryRenderedFeatures({ layers: ['bike'] })
      .filter((f) => f.properties.class === 'lane' && (f.properties.side === 'left' || f.properties.side === 'right'))
    let best = null
    for (const f of lanes) {
      const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates
      for (const line of lines) {
        for (let i = 1; i < line.length; i++) {
          const [a, b] = [line[i - 1], line[i]]
          const len = Math.hypot((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1])
          if (!best || len > best.len) best = { a, b, len, side: f.properties.side, name: f.properties['name:he'] ?? f.properties.name ?? '' }
        }
      }
    }
    return best
  })
  if (!pick) {
    errors.push('overlay: no one-sided painted lane rendered in the default view to check its side')
    return
  }
  const mid = [(pick.a[0] + pick.b[0]) / 2, (pick.a[1] + pick.b[1]) / 2]
  await page.evaluate((center) => window.__map.map.jumpTo({ center, zoom: 17.5, bearing: 0, pitch: 0 }), mid)
  await page
    .waitForFunction(() => window.__map.map.loaded() && window.__map.map.areTilesLoaded(), null, { timeout: 15000 })
    .catch(() => errors.push('lane: tiles not loaded within 15 s after zooming'))
  const hits = await page.evaluate(({ a, b, side }) => {
    const map = window.__map.map
    const [pa, pb] = [map.project(a), map.project(b)]
    const c = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }
    const len = Math.hypot(pb.x - pa.x, pb.y - pa.y)
    // Screen y points down, so the right of direction (dx, dy) is (-dy, dx).
    const n = { x: -(pb.y - pa.y) / len, y: (pb.x - pa.x) / len }
    const out = []
    for (let d = -24; d <= 24; d += 0.5) {
      const p = [c.x + n.x * d, c.y + n.y * d]
      const f = map
        .queryRenderedFeatures(p, { layers: ['bike'] })
        .some((g) => g.properties.class === 'lane' && g.properties.side === side)
      if (f) out.push(d)
    }
    return out
  }, pick)
  const wantSign = pick.side === 'right' ? 1 : -1
  const wrong = hits.filter((d) => Math.sign(d) !== wantSign)
  const where = `${pick.name || 'unnamed'} @ ${mid.map((v) => v.toFixed(5)).join(',')}`
  if (hits.length === 0) errors.push(`lane: ${pick.side} lane on ${where} not hit across its way at z17.5`)
  else if (wrong.length > 0) errors.push(`lane: ${pick.side} lane on ${where} drawn on the wrong side (hits at ${hits.join(',')} px)`)
  else console.log(`qa:smoke ${pick.side} lane on ${where} drawn ${Math.min(...hits.map(Math.abs))}–${Math.max(...hits.map(Math.abs))} px to its ${pick.side} ✓`)
  await page.screenshot({ path: laneShot })
}

const style = basemapLabel
if (loaded && errors.length === 0) {
  console.log(`qa:smoke PASS — map loaded, 0 console/page errors · basemap ${style} · ${shot}`)
  process.exit(0)
}
console.error(`qa:smoke FAIL · basemap ${style} · screenshot ${shot}`)
for (const e of errors) console.error(`  - ${e}`)
process.exit(1)
