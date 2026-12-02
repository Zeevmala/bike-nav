Autonomous iteration on bike-nav. Read CLAUDE.md first and obey its invariants. The design
is a ratchet (see docs/factory.md): a fixed spec, judges you may not weaken, one change per
tick, keep it only if every judge says it is at least as good, and log every outcome.
Each run:

1. **Baseline first.** Before touching anything, run `npm ci && npm run verify` on the
   checkout. Red → fixing that is this tick's item (log it as `fix`), nothing else.
2. Read specs/TODO.md; take the FIRST unchecked `- [ ]` item only.
3. Implement exactly that item to its Accept criteria. Nothing else: no drive-by
   refactors, no second item, no scope growth.
4. **Judges are fixed.** You may add tests, gates, golden cases and fixtures. You may not
   delete or skip tests, loosen a golden case, threshold or the route baseline, change the
   verify/lint/test/build scripts, lower TS strictness, or edit the protected files listed
   in `src/lib/judgeGuard.ts`. Never write a `Judge-Change:` trailer: that is a human's
   signature. If an item seems to need a judge change, that is a BLOCKED item (step 7).
5. Verify: `npm run verify` (must exit 0) and
   `node --experimental-strip-types scripts/factory/judge-guard.ts origin/main HEAD`
   (must exit 0). If you touched routing, costing, the golden set or the graph build, the
   live gate (`npm run verify:routes`) runs in Routing CI and must pass, including the
   ratchet against `specs/route-baseline.json`. When it prints IMPROVED, commit the
   printed baseline (a follow-up commit on the same item is fine).
6. **Keep:** green → one conventional commit containing the change AND the item flipped to
   `- [x]` in specs/TODO.md with a one-line *(Done YYYY-MM-DD: what + how verified)* note.
7. **Discard:** same failure twice in this run → `git reset --hard` to the tick's start
   (keep nothing half-done), then under `## Blocked` in specs/TODO.md add a line starting
   `BLOCKED: <item> — <reason + what was tried>` and commit only that state change.
8. **Log every tick**, kept or not: append one row to `specs/results.tsv`
   (`date_utc, item, status, commit, verify, live_gate, note`; status is one of
   `keep`, `fix`, `discard`, `blocked`, `empty`) in the tick's last commit. Fill
   `live_gate` from CI once it has run (the next tick may complete the previous row).
9. **Keep the queue fed.** If at most one unchecked item remains after this tick, end the
   PR description with a "Queue low" section proposing the next 2–3 items from the
   Backlog, each written in the queue's format (scope + Accept). Propose only: never add
   them to the queue yourself.
10. Exit after one item regardless of outcome.
