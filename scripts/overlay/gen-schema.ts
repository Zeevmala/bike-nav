/**
 * `npm run gen:overlay-schema`: write pipeline/bike-overlay.yml (Planetiler custom-map schema
 * for the bike overlay) from src/lib/bikeTags.ts, with specs/bike-tag-fixtures.json as its
 * `examples`. The YAML is committed but generated; src/lib/overlaySchema.test.ts fails on
 * any drift. Runs on Node ≥ 22.6 via type stripping (no build step).
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildOverlaySchema, toYaml } from '../../src/lib/overlaySchema.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const fixtures = JSON.parse(readFileSync(resolve(root, 'specs/bike-tag-fixtures.json'), 'utf8')).fixtures
const out = resolve(root, 'pipeline/bike-overlay.yml')
const yaml = toYaml(buildOverlaySchema(fixtures))
writeFileSync(out, yaml)
console.log(`wrote ${out} (${yaml.split('\n').length - 1} lines, ${fixtures.length} examples)`)
