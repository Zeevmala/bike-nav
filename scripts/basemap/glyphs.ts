// Self-hosted map glyphs (no third-party font host, no key): serves and emits the SDF glyph
// PBFs from `smp-noto-glyphs` (GoNotoKurrent: Latin, Hebrew, Arabic, … ; OFL-1.1 data) at
// `<base>glyphs/<fontstack>/<range>.pbf`, the URL template `src/lib/basemap.ts` puts in
// the style. Ranges the package does not ship get an empty PBF, so MapLibre draws nothing
// for them instead of logging a 404.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

/** Must match BASEMAP_FONT in src/lib/basemap.ts (the only font stack the style asks for). */
const FONTSTACK = 'Noto Sans Regular'
const RANGE = /^(\d+)-(\d+)$/

const glyphDir = join(
  dirname(createRequire(import.meta.url).resolve('smp-noto-glyphs/package.json')),
  'fixtures',
  'glyphs',
)

/** Raw PBF for a 256-codepoint range ("0-255"), empty if the package has none; null if invalid. */
export function glyphRange(range: string): Uint8Array | null {
  const m = RANGE.exec(range)
  if (!m) return null
  const start = Number(m[1])
  if (start % 256 !== 0 || Number(m[2]) !== start + 255 || start > 65280) return null
  try {
    return gunzipSync(readFileSync(join(glyphDir, `${range}.pbf.gz`)))
  } catch {
    return new Uint8Array(0)
  }
}

export function glyphsPlugin(): Plugin {
  let base = '/'
  return {
    name: 'bike-nav-glyphs',
    configResolved(config) {
      base = config.base
    },
    configureServer(server) {
      const prefix = `${base}glyphs/`
      server.middlewares.use((req, res, next) => {
        const path = decodeURIComponent((req.url ?? '').split('?')[0])
        if (!path.startsWith(prefix)) return next()
        const range = path.slice(prefix.length).split('/').pop()?.replace(/\.pbf$/, '') ?? ''
        const pbf = glyphRange(range)
        if (!pbf) {
          res.statusCode = 404
          res.end()
          return
        }
        res.setHeader('Content-Type', 'application/x-protobuf')
        res.end(pbf)
      })
    },
    generateBundle() {
      for (let start = 0; start <= 65280; start += 256) {
        const range = `${start}-${start + 255}`
        this.emitFile({
          type: 'asset',
          fileName: `glyphs/${FONTSTACK}/${range}.pbf`,
          source: glyphRange(range) ?? new Uint8Array(0),
        })
      }
    },
  }
}
