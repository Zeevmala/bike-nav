/**
 * Judge guard CLI: `node --experimental-strip-types scripts/factory/judge-guard.ts [base] [head]`
 * (defaults: origin/main, HEAD). Diffs the merge-base of base..head against head and
 * applies src/lib/judgeGuard.ts. Exit 1 when the range weakens a judge (tests, gates,
 * golden set, route baseline, verifier, strictness) without a `Judge-Change:` trailer.
 * Runs in CI on every PR (.github/workflows/judge-guard.yml) and in every factory tick.
 */
import { execFileSync } from 'node:child_process'
import { checkJudge, type FileChange } from '../../src/lib/judgeGuard.ts'

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 << 20 })
const show = (rev: string, path: string): string | undefined => {
  try {
    return git('show', `${rev}:${path}`)
  } catch {
    return undefined
  }
}

const [base = 'origin/main', head = 'HEAD'] = process.argv.slice(2)
const mergeBase = git('merge-base', base, head).trim()
const changes: FileChange[] = git('diff', '--name-status', '--no-renames', mergeBase, head)
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [status, path] = line.split('\t')
    return {
      path,
      before: status === 'A' ? undefined : show(mergeBase, path),
      after: status === 'D' ? undefined : show(head, path),
    }
  })
const messages = git('log', '--format=%B%x00', `${mergeBase}..${head}`).split('\0')

const r = checkJudge(changes, messages)
console.log(`judge guard: ${changes.length} changed files in ${mergeBase.slice(0, 7)}..${head}`)
for (const v of r.violations) console.log(`  ${r.override ? 'WAIVED' : 'FAIL'}  ${v.rule}  ${v.path}: ${v.detail}`)
if (r.override) console.log(`  waived by Judge-Change: ${r.override}`)
else if (!r.ok) console.log('A judge was weakened. Revert it, or have a human add a `Judge-Change: <reason>` trailer.')
else console.log('  ok: no judge weakened')
process.exit(r.ok ? 0 : 1)
