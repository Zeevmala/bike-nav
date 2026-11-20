// Render smoke gate (`npm run qa:smoke`).
//
// Builds the app with the QA oracle enabled, serves it with `vite preview`, loads it in
// headless Chromium (playwright-core) and passes only if the MapLibre `load` event fires
// with zero console errors and zero page errors. Always writes a screenshot to
// scripts/qa/out/. Exit 0 = green.
//
// With our own basemap (the default) it also requires the PMTiles source to have rendered
// features, so a blank map with a silently empty source cannot pass.
//
// Env:
//   VITE_BASEMAP        'own' (default: public/basemap.pmtiles from pipeline/build_tiles.sh)
//                       or 'openfreemap' (dev fallback)
//   VITE_BASEMAP_STYLE  override the basemap style URL (e.g. a 404 to prove the gate fails)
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
  } catch {
    if (errors.length === 0) {
      errors.push(`map: MapLibre 'load' event did not fire within ${timeout} ms`)
    } else {
      errors.push("map: errors before MapLibre 'load' event")
    }
  }
  await page.screenshot({ path: shot })
} finally {
  await browser.close()
  await new Promise((resolve) => server.httpServer.close(resolve))
}

const style = basemapLabel
if (loaded && errors.length === 0) {
  console.log(`qa:smoke PASS — map loaded, 0 console/page errors · basemap ${style} · ${shot}`)
  process.exit(0)
}
console.error(`qa:smoke FAIL · basemap ${style} · screenshot ${shot}`)
for (const e of errors) console.error(`  - ${e}`)
process.exit(1)
