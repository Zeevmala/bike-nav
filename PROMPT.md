Autonomous iteration on bike-nav. Read CLAUDE.md first and obey its invariants. Each run:

1. Read specs/TODO.md; take the FIRST unchecked `- [ ]` item only.
2. Implement exactly that item to its Accept criteria. Nothing else — no drive-by
   refactors, no second item, no scope growth.
3. Run the verifier: `npm run verify` (must exit 0). If you touched routing, costing or the
   graph build and the golden-route gate exists, run it too and it must pass.
4. Green → one conventional commit containing the change AND the item flipped to
   `- [x]` in specs/TODO.md, with a one-line *(Done YYYY-MM-DD: what + how verified)* note.
5. Same failure twice in this run → under `## Blocked` in specs/TODO.md add a line
   starting `BLOCKED: <item> — <reason + what was tried>`, commit only that state-file
   change, and stop.
6. Exit after one item regardless of outcome.
