/**
 * Judge guard: the factory's agent may build anything, but it may not quietly weaken the
 * things that judge its work (Karpathy's autoresearch keeps `prepare.py`, the evaluator,
 * out of the agent's reach for the same reason). Pure rules over before/after file
 * contents; `scripts/factory/judge-guard.ts` feeds them from `git` for a PR range.
 *
 * Adding tests, gates or golden cases is always allowed. Removing or loosening any of
 * them needs a `Judge-Change: <reason>` trailer in one of the range's commit messages,
 * which autonomous ticks must never write (PROMPT.md): they record BLOCKED instead, and a
 * human (or a human-directed thread) makes the change visibly.
 */

export interface FileChange {
  path: string
  /** Content at the base; undefined when the file was added. */
  before?: string
  /** Content at the head; undefined when the file was deleted. */
  after?: string
}

export interface JudgeViolation {
  rule: string
  path: string
  detail: string
}

export interface JudgeResult {
  ok: boolean
  violations: JudgeViolation[]
  /** The Judge-Change reason that waives the violations, if any. */
  override: string | null
}

/** Files whose every modification or deletion is a judge change. Additions are free. */
export const PROTECTED_FILES: readonly string[] = [
  'eslint.config.js',
  'src/lib/judgeGuard.ts',
  'src/lib/ratchet.ts',
  'scripts/factory/judge-guard.ts',
  '.github/workflows/judge-guard.yml',
  '.github/workflows/factory-automerge.yml',
]

const TEST_FILE = /\.test\.tsx?$/
const SOURCE_FILE = /^(src|scripts)\/.*\.(ts|tsx|mjs|js)$/

/** Escape hatches that make a gate pass without making the code right. */
const ESCAPE_HATCHES: readonly { name: string; re: RegExp }[] = [
  { name: '.skip/.only/.todo', re: /\b(?:it|test|describe)(?:\.\w+)*\.(?:skip|only|todo)\b/g },
  { name: 'xit/xdescribe', re: /\bx(?:it|describe|test)\(/g },
  { name: 'eslint-disable', re: /eslint-disable/g },
  { name: '@ts-ignore/@ts-nocheck', re: /@ts-(?:ignore|nocheck)\b/g },
]

/** `it(` / `test(` / `it.each(...)(` call sites; a proxy for test count that is stable under edits. */
const TEST_CALL = /\b(?:it|test)(?:\.each\([^)]*\))?\s*\(/g

const count = (s: string | undefined, re: RegExp) => (s ? (s.match(re) ?? []).length : 0)

const VERIFY_SCRIPTS = ['verify', 'lint', 'test', 'build', 'typecheck'] as const
const STRICT_FLAGS = ['strict', 'noUnusedLocals', 'noUnusedParameters', 'noFallthroughCasesInSwitch', 'erasableSyntaxOnly'] as const

function parseJson(s: string | undefined): unknown {
  if (s === undefined) return undefined
  try {
    // tsconfig files may carry /* */ and // comments.
    return JSON.parse(s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))
  } catch {
    return undefined
  }
}

type Json = Record<string, unknown>
const obj = (x: unknown): Json => (x && typeof x === 'object' ? (x as Json) : {})

interface GoldenCaseLike {
  id?: string
  maxKm?: number
  knownFailures?: unknown[]
  [k: string]: unknown
}

/** Case keys that carry expectations (`mustUseNames`, `expectViolations`, …): may grow, never shrink. */
const EXPECTATION_KEY = /^(?:must|forbid|require|expect)/

function goldenRules(c: FileChange, out: JudgeViolation[]) {
  const b = obj(parseJson(c.before))
  const a = obj(parseJson(c.after))
  const add = (detail: string) => out.push({ rule: 'golden-set-loosened', path: c.path, detail })
  const cases = (x: Json, k: string) => (Array.isArray(x[k]) ? (x[k] as GoldenCaseLike[]) : [])
  for (const key of ['cases', 'negativeControls']) {
    const after = new Map(cases(a, key).map((x) => [x.id, x]))
    for (const bc of cases(b, key)) {
      const ac = after.get(bc.id)
      if (!ac) {
        add(`${key} "${bc.id}" removed`)
        continue
      }
      if (typeof bc.maxKm === 'number' && (typeof ac.maxKm !== 'number' || ac.maxKm > bc.maxKm)) {
        add(`"${bc.id}" maxKm ${bc.maxKm} → ${ac.maxKm ?? 'none'}`)
      }
      if ((ac.knownFailures?.length ?? 0) > (bc.knownFailures?.length ?? 0)) add(`"${bc.id}" gained a knownFailures entry`)
      for (const k of Object.keys(bc).filter((k) => EXPECTATION_KEY.test(k))) {
        const nb = Array.isArray(bc[k]) ? (bc[k] as unknown[]).length : 1
        const na = !(k in ac) ? 0 : Array.isArray(ac[k]) ? (ac[k] as unknown[]).length : 1
        if (na < nb) add(`"${bc.id}" ${k} ${nb} → ${na} entries`)
      }
    }
  }
  const list = (x: Json, k: string) => (Array.isArray(x[k]) ? (x[k] as string[]) : [])
  for (const cls of list(b, 'forbidRoadClasses')) {
    if (!list(a, 'forbidRoadClasses').includes(cls)) add(`forbidRoadClasses lost ${cls}`)
  }
  for (const cls of list(a, 'allowWhenSeparated')) {
    if (!list(b, 'allowWhenSeparated').includes(cls)) add(`allowWhenSeparated gained ${cls}`)
  }
}

function baselineRules(c: FileChange, out: JudgeViolation[]) {
  const b = obj(parseJson(c.before))
  const a = obj(parseJson(c.after))
  // A new extract, or fewer cases, is a reset a human signs. More cases (the golden set
  // grew) is a fresh measurement of a bigger question: allowed, values not comparable.
  const nb = typeof b.cases === 'number' ? b.cases : 0
  const na = typeof a.cases === 'number' ? a.cases : 0
  if (b.extractDate !== a.extractDate || na < nb) {
    out.push({ rule: 'baseline-reset', path: c.path, detail: `extract ${b.extractDate} → ${a.extractDate}, cases ${nb} → ${na}` })
    return
  }
  if (na > nb) return
  const num = (x: unknown) => (typeof x === 'number' ? x : NaN)
  for (const k of ['dedicatedPct', 'bikeInfraPct']) {
    if (!(num(a[k]) >= num(b[k]))) out.push({ rule: 'baseline-lowered', path: c.path, detail: `${k} ${b[k]} → ${a[k]}` })
  }
  if (!(num(a.km) <= num(b.km))) out.push({ rule: 'baseline-lowered', path: c.path, detail: `km ${b.km} → ${a.km}` })
}

function profileRules(c: FileChange, out: JudgeViolation[]) {
  const val = (s: string | undefined, name: string) => {
    const m = s && new RegExp(`export const ${name}\\s*=\\s*([\\d.]+)`).exec(s)
    return m ? Number(m[1]) : undefined
  }
  const loosened = (name: string, worse: (b: number, a: number) => boolean) => {
    const b = val(c.before, name)
    const a = val(c.after, name)
    if (b !== undefined && (a === undefined || worse(b, a))) {
      out.push({ rule: 'gate-threshold-loosened', path: c.path, detail: `${name} ${b} → ${a ?? 'removed'}` })
    }
  }
  loosened('MAX_EXTRA_DISTANCE_PCT', (b, a) => a > b)
  loosened('MIN_COMPARED_CASES', (b, a) => a < b)
}

function packageRules(c: FileChange, out: JudgeViolation[]) {
  const b = obj(obj(parseJson(c.before)).scripts)
  const a = obj(obj(parseJson(c.after)).scripts)
  for (const k of VERIFY_SCRIPTS) {
    if (k in b && b[k] !== a[k]) out.push({ rule: 'verifier-changed', path: c.path, detail: `scripts.${k}: ${b[k]} → ${a[k] ?? 'removed'}` })
  }
}

function tsconfigRules(c: FileChange, out: JudgeViolation[]) {
  const b = obj(obj(parseJson(c.before)).compilerOptions)
  const a = obj(obj(parseJson(c.after)).compilerOptions)
  for (const k of STRICT_FLAGS) {
    if (b[k] === true && a[k] !== true) out.push({ rule: 'strictness-lowered', path: c.path, detail: `${k} true → ${a[k] ?? 'removed'}` })
  }
}

/** The first `Judge-Change: <reason>` trailer (reason ≥ 10 chars) in the range's commits. */
export function findOverride(commitMessages: readonly string[]): string | null {
  for (const m of commitMessages) {
    const hit = /^Judge-Change:\s*(.{10,})$/m.exec(m)
    if (hit) return hit[1].trim()
  }
  return null
}

export function checkJudge(changes: readonly FileChange[], commitMessages: readonly string[]): JudgeResult {
  const v: JudgeViolation[] = []
  for (const c of changes) {
    if (c.before === undefined) continue // additions never weaken a judge
    if (PROTECTED_FILES.includes(c.path)) {
      v.push({ rule: 'protected-file', path: c.path, detail: c.after === undefined ? 'deleted' : 'modified' })
    }
    if (TEST_FILE.test(c.path)) {
      const nb = count(c.before, TEST_CALL)
      const na = count(c.after, TEST_CALL)
      if (c.after === undefined) v.push({ rule: 'tests-removed', path: c.path, detail: `test file deleted (${nb} tests)` })
      else if (na < nb) v.push({ rule: 'tests-removed', path: c.path, detail: `${nb} → ${na} tests` })
    }
    if (SOURCE_FILE.test(c.path) && c.after !== undefined) {
      for (const h of ESCAPE_HATCHES) {
        const nb = count(c.before, h.re)
        const na = count(c.after, h.re)
        if (na > nb) v.push({ rule: 'escape-hatch', path: c.path, detail: `${h.name} ${nb} → ${na}` })
      }
    }
    if (c.path === 'specs/golden-routes.json') goldenRules(c, v)
    if (c.path === 'specs/route-baseline.json') baselineRules(c, v)
    if (c.path === 'src/lib/profile.ts') profileRules(c, v)
    if (c.path === 'package.json') packageRules(c, v)
    if (/^tsconfig(\.\w+)?\.json$/.test(c.path)) tsconfigRules(c, v)
  }
  const override = v.length ? findOverride(commitMessages) : null
  return { ok: v.length === 0 || override !== null, violations: v, override }
}
