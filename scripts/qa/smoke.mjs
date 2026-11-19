// Render smoke gate (`npm run qa:smoke`).
//
// Builds the app with the QA oracle enabled, serves it with `vite preview`, loads it in
// headless Chromium (playwright-core) and passes only if the MapLibre `load` event fires
// with zero console errors and zero page errors. Always writes a screenshot to
// scripts/qa/out/. Exit 0 = green.
//
// Env:
//   VITE_BASEMAP_STYLE  override the basemap style URL (e.g. a 404 to prove the gate fails)
//   QA_TIMEOUT_MS       how long to wait for the map `load` event (default 45000)
//   QA_CHROMIUM_PATH    use this Chromium binary instead of playwright-core's own
import { mkdirSync } from 'node:fs'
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

const style = process.env.VITE_BASEMAP_STYLE || '(default prototype style)'
if (loaded && errors.length === 0) {
  console.log(`qa:smoke PASS — map loaded, 0 console/page errors · style ${style} · ${shot}`)
  process.exit(0)
}
console.error(`qa:smoke FAIL · style ${style} · screenshot ${shot}`)
for (const e of errors) console.error(`  - ${e}`)
process.exit(1)
