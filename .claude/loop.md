Maintenance tick for bike-nav. In order:

1. `git status` — finished work sitting uncommitted? Run `npm run verify`; green →
   conventional commit. Broken → fix if small, otherwise record it under `## Blocked`
   in specs/TODO.md.
2. `gh run list --limit 3` — CI red? Pull the failing job log, diagnose, push a minimal fix.
3. If specs/TODO.md has a `BLOCKED:` line, attempt ONE fresh approach; if it fails again,
   leave it for a human.
4. Otherwise execute one iteration of PROMPT.md (which also logs the tick to
   specs/results.tsv and runs the judge guard) (first unchecked item in specs/TODO.md).

If everything is green and quiet, say so in one line.
