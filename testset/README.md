# Test set

- `known-answers/<id>.json`: the right answer for one statement, extracted by hand and checked by a
  second person. Format: `KnownAnswer` in `packages/core/src/scoring/scorer.ts`. Money is whole paise,
  dates are ISO.
- `files/<file>`: the original statement. **Git-ignored**: real statements never enter the repository.
- `outputs/<id>.json`: Verixel's output for that statement (`ExtractionOutput`), written by a test-set run.
- Mark a fifth of the set `"heldOut": true`: never used to tune profiles or prompts, only to measure.

`synthetic-001` is made up, to show the format; its output carries one deliberate misread that the
balance chain catches.

Run: `pnpm score`
