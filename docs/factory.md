# The factory, and how it maps to Karpathy's autoresearch loop

> Audit of 2026-11-26. Reference design: Andrej Karpathy's
> [autoresearch](https://github.com/karpathy/autoresearch) (March 2026), the best-known
> "agent works unattended overnight" loop, plus his recurring rule for AI-assisted work:
> keep the generate → verify loop fast and keep the AI on a short leash.

## The reference design in five rules

autoresearch has three files and one loop. A human writes `program.md` (the instructions).
The agent may edit only `train.py`. `prepare.py` holds the data and the evaluation, and the
agent may not touch it. Each experiment runs on a fixed 5-minute budget and is scored on
one number (`val_bpb`). Better → the commit stays and the branch advances. Equal or
worse → `git reset`. Every attempt, kept or not, goes as a row into `results.tsv`. Then it
loops, without asking.

| # | Rule | Why it matters |
|---|---|---|
| R1 | Human-owned spec (`program.md`) | The human steers by editing text, not by babysitting |
| R2 | Fixed judge the agent cannot edit (`prepare.py`) | An agent that can edit its judge will eventually "pass" by weakening it |
| R3 | One scalar metric, compared to the last kept state | Pass/fail cannot tell "a bit worse" from "same"; a ratchet can |
| R4 | Keep or discard, every attempt | No half-finished state survives a failed attempt |
| R5 | Log every attempt (`results.tsv`) | The human audits the run afterwards from one file |
| R6 | Fixed budget per attempt, small edit surface | Attempts are comparable and cheap to throw away |
| R7 | Runs unattended until stopped | Throughput comes from not waiting for a human |

## bike-nav before this change

| Rule | bike-nav | Verdict |
|---|---|---|
| R1 spec | `specs/TODO.md` queue + Accept criteria, `PROMPT.md`, `CLAUDE.md` invariants | **Match**, and stronger: each item has its own definition of done |
| R2 fixed judge | `npm run verify`, golden-route gate, render smoke. But the tick could edit all of them: delete a test, raise a `maxKm`, add an XFAIL, relax `MAX_EXTRA_DISTANCE_PCT` | **Gap.** Only review stopped it |
| R3 scalar ratchet | Gates are pass/fail. The cost-profile gate compares to Valhalla's default, not to our last accepted numbers, so a change could drop dedicated share from 46.2% to 44.8% and stay green | **Gap** |
| R4 keep/discard | Same failure ×2 → `BLOCKED:`; no instruction to throw away the half-done work | **Partial** |
| R5 log | Done notes in TODO.md and prose in PROJECT_STATE.md; nothing records a blocked or empty tick, and nothing is machine-readable | **Gap** |
| R6 budget | ≤ 12 iterations, 1 item, ≤ 3 sub-agents; items are deliberately small | **Match** |
| R7 unattended | Runs every 12 h but stops at a PR. Merges lag, so PR 5 now stacks items 2–4 and the queue empties without anyone being told | **Gap**: human merge was the bottleneck, plus a stall risk when the queue runs dry |

The pieces where bike-nav already goes beyond autoresearch: live gates against real data
(Valhalla built from a pinned, md5-checked extract), P0 invariants that no metric can trade
away, and generated artifacts that are rebuilt rather than committed.

## What this change adds

1. **Judge guard (R2).** `src/lib/judgeGuard.ts` + `scripts/factory/judge-guard.ts`, run in
   every tick and as a PR check (`.github/workflows/judge-guard.yml`). It fails when a range
   deletes or skips tests, adds `eslint-disable`/`@ts-ignore`, removes or loosens a golden
   case (`maxKm` up, a new `knownFailures`, a negative control expecting less), lowers the
   route baseline, raises the profile gate's thresholds, changes the verify/lint/test/build
   scripts, lowers TS strictness, or edits the guard and ratchet themselves. Adding tests or
   gates is always free. A human waives it with a `Judge-Change: <reason>` commit trailer,
   which ticks are told never to write.
2. **Route-quality ratchet (R3).** `specs/route-baseline.json` holds the last accepted live
   numbers for the golden set (comfort-v0: 46.2% dedicated, 60.0% dedicated + lane,
   50.18 km over 12 cases). `npm run verify:routes` fails when a change drops either share by
   more than 0.5 pp or adds more than 2% distance; on an improvement it prints the new
   baseline to commit. A new profile is judged against the old profile's numbers.
3. **Keep or discard (R4).** `PROMPT.md` now starts each tick with a baseline verify and
   resets the work tree when an item is blocked.
4. **Results ledger (R5).** `specs/results.tsv`, one row per tick (`keep`, `fix`, `discard`,
   `blocked`, `empty`), backfilled from git history.
5. **Queue feeding.** When at most one item is left, the tick proposes the next 2–3 in its
   PR description. It never queues them itself: the queue stays the human's spec (R1).
6. **Next work queued:** traffic-stress (LTS) v0 in three items, because the last tuning
   tick showed Valhalla's own knobs saturate (`use_roads` ≤ 0.15 changes nothing) and the
   ratchet needs a lever that can move it.

7. **Advance the branch (R7), decided by Ze'ev 2026-11-26.**
   `.github/workflows/factory-automerge.yml` merges the `loop/auto` PR once every check run
   on its head commit has completed green: `verify` (CI incl. tile builds and render smoke),
   `guard` (judge guard), and `valhalla` (Routing) whenever the PR touched routing. It runs
   from `main`'s copy of the workflow, so a PR cannot rewrite the rules it is merged by, and
   it is a protected file. Ticks still never merge. Opt out per PR with the
   `no-automerge` label. After merging it dispatches CI and Routing on `main`, because a
   merge made with `GITHUB_TOKEN` fires no push workflows. Ze'ev reviews after the fact and
   reverts if needed.

## What stays a human decision

- **The schedule and the per-tick budget.**
- **Holding a PR** (`no-automerge`) and reverting a merged one.
- **Any `Judge-Change:`**: loosening a judge, resetting the baseline, or bumping the extract.
