import { describe, expect, it } from 'vitest'
import goldenJson from '../../specs/golden-routes.json'
import { checkJudge, findOverride, type FileChange } from './judgeGuard.ts'

const golden = JSON.stringify(goldenJson, null, 2)
const g = () => structuredClone(goldenJson) as typeof goldenJson & Record<string, unknown>
const change = (path: string, before: string | undefined, after: string | undefined): FileChange => ({ path, before, after })
const rules = (changes: FileChange[], msgs: string[] = []) => checkJudge(changes, msgs).violations.map((v) => v.rule)

const TESTS = "describe('x', () => {\n  it('a', () => {})\n  it('b', () => {})\n  it.each([1, 2])('c %s', () => {})\n})\n"

describe('checkJudge', () => {
  it('passes additions of anything, including new protected files and tests', () => {
    expect(checkJudge([change('src/lib/judgeGuard.ts', undefined, 'x'), change('src/lib/new.test.ts', undefined, TESTS)], []).ok).toBe(true)
  })

  it('passes ordinary source edits and growing test files', () => {
    expect(rules([change('src/lib/a.ts', 'const a = 1\n', 'const a = 2\n')])).toEqual([])
    expect(rules([change('src/lib/a.test.ts', TESTS, TESTS + "it('d', () => {})\n")])).toEqual([])
  })

  it('flags fewer tests and deleted test files', () => {
    expect(rules([change('src/lib/a.test.ts', TESTS, TESTS.replace("  it('b', () => {})\n", ''))])).toEqual(['tests-removed'])
    expect(rules([change('src/lib/a.test.ts', TESTS, undefined)])).toEqual(['tests-removed'])
  })

  it('flags new escape hatches in source', () => {
    for (const hatch of ["it.skip('a', () => {})", "describe.only('x', () => {})", "test.todo('later')", "xit('a', () => {})", '// eslint-disable-next-line', '// @ts-ignore']) {
      expect(rules([change('src/lib/a.test.ts', TESTS, TESTS + hatch + '\n')])).toContain('escape-hatch')
    }
    // An existing hatch that stays is not a new one.
    const withOne = TESTS + '// eslint-disable-next-line\n'
    expect(rules([change('src/lib/a.test.ts', withOne, withOne + "it('e', () => {})\n")])).toEqual([])
  })

  it('flags any change to a protected judge file', () => {
    expect(rules([change('eslint.config.js', 'a', 'b')])).toEqual(['protected-file'])
    expect(rules([change('src/lib/ratchet.ts', 'a', undefined)])).toEqual(['protected-file'])
  })

  it('flags a loosened golden set and allows a tightened one', () => {
    const tighter = g()
    tighter.cases[0].maxKm = tighter.cases[0].maxKm - 0.5
    tighter.cases.push({ ...tighter.cases[0], id: 'new-case' })
    expect(rules([change('specs/golden-routes.json', golden, JSON.stringify(tighter))])).toEqual([])

    const looser = g()
    looser.cases[0].maxKm += 1
    expect(rules([change('specs/golden-routes.json', golden, JSON.stringify(looser))])).toEqual(['golden-set-loosened'])

    const dropped = g()
    dropped.cases.pop()
    dropped.negativeControls[0].expectViolations = ['forbidden-road-class']
    expect(rules([change('specs/golden-routes.json', golden, JSON.stringify(dropped))])).toEqual(['golden-set-loosened', 'golden-set-loosened'])

    const xfail = g()
    const target = xfail.cases.find((c) => !('knownFailures' in c))!
    Object.assign(target, { knownFailures: [{ kind: 'too-long', finding: 'x' }] })
    expect(rules([change('specs/golden-routes.json', golden, JSON.stringify(xfail))])).toEqual(['golden-set-loosened'])

    const unforbid = g()
    unforbid.forbidRoadClasses = ['motorway']
    expect(rules([change('specs/golden-routes.json', golden, JSON.stringify(unforbid))])).toEqual(['golden-set-loosened'])
  })

  it('lets the route baseline ratchet forward only', () => {
    const b = { profileId: 'p', extractDate: '261118', cases: 12, dedicatedPct: 46.2, bikeInfraPct: 60, km: 50.18, source: 'a' }
    const s = (o: object) => JSON.stringify({ ...b, ...o })
    expect(rules([change('specs/route-baseline.json', s({}), s({ dedicatedPct: 47, km: 50, source: 'b' }))])).toEqual([])
    expect(rules([change('specs/route-baseline.json', s({}), s({ dedicatedPct: 45 }))])).toEqual(['baseline-lowered'])
    expect(rules([change('specs/route-baseline.json', s({}), s({ km: 51 }))])).toEqual(['baseline-lowered'])
    expect(rules([change('specs/route-baseline.json', s({}), s({ cases: 13, dedicatedPct: 40 }))])).toEqual([])
    expect(rules([change('specs/route-baseline.json', s({}), s({ cases: 11 }))])).toEqual(['baseline-reset'])
    expect(rules([change('specs/route-baseline.json', s({}), s({ extractDate: '261201' }))])).toEqual(['baseline-reset'])
    expect(rules([change('specs/route-baseline.json', s({}), s({ profileId: 'q', dedicatedPct: 45 }))])).toEqual(['baseline-lowered'])
  })

  it('flags loosened profile thresholds', () => {
    const p = (x: number, n: number) => `export const MAX_EXTRA_DISTANCE_PCT = ${x}\nexport const MIN_COMPARED_CASES = ${n}\n`
    expect(rules([change('src/lib/profile.ts', p(10, 8), p(8, 9))])).toEqual([])
    expect(rules([change('src/lib/profile.ts', p(10, 8), p(15, 8))])).toEqual(['gate-threshold-loosened'])
    expect(rules([change('src/lib/profile.ts', p(10, 8), p(10, 4))])).toEqual(['gate-threshold-loosened'])
  })

  it('flags verifier scripts and strictness flags, not other package or tsconfig edits', () => {
    const pkg = (verify: string, extra = {}) => JSON.stringify({ scripts: { verify, dev: 'vite', ...extra } })
    expect(rules([change('package.json', pkg('a && b'), pkg('a && b', { 'gen:x': 'y' }))])).toEqual([])
    expect(rules([change('package.json', pkg('a && b'), pkg('a'))])).toEqual(['verifier-changed'])
    const ts = (o: object) => `{\n  /* c */\n  "compilerOptions": ${JSON.stringify(o)},\n  "include": ["src"]\n}`
    expect(rules([change('tsconfig.app.json', ts({ noUnusedLocals: true }), ts({ noUnusedLocals: true, lib: ['DOM'] }))])).toEqual([])
    expect(rules([change('tsconfig.app.json', ts({ noUnusedLocals: true }), ts({}))])).toEqual(['strictness-lowered'])
  })

  it('is waived only by a Judge-Change trailer with a real reason', () => {
    const c = [change('eslint.config.js', 'a', 'b')]
    expect(checkJudge(c, ['fix: x\n\nJudge-Change: ok']).ok).toBe(false)
    const r = checkJudge(c, ['feat: y', 'chore: lint\n\nJudge-Change: ignore generated overlay schema dir\n'])
    expect(r).toMatchObject({ ok: true, override: 'ignore generated overlay schema dir' })
    expect(r.violations).toHaveLength(1)
    expect(findOverride(['Judge-Change in prose: not a trailer line'])).toBeNull()
  })
})
