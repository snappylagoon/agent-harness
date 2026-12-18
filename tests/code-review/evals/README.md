# Code review evals (offline)

An offline harness for the code review pipeline. It runs paired cases through the REAL pure stages of `packages/plugin-code-review`
(select, path normalise, anchor, dedupe, conservative filter, verify, gate) with a scripted fake model. It never calls a real model,
a network or a credential. A real-model run is a later, separate job. It runs on every `bun test tests/code-review`.

## Case format (`Types.ts`, `cases/`)

An `EvalCase` has `id`, `group` (`EvalGroup`: correctness, security, concurrency, removed_behavior, pre_existing), `kind`, `pairId`,
`file` (`path`, `status`, `size`), `diff` and an optional `fileContent`.

- `diff` is the unified diff of ONE file. Write it with `hunk(oldStart, newStart, rows)` from `cases/Diff.ts`: each row starts with a
  space (context), `+` or `-`. The `@@` counts are computed.
- A `Flag` case holds a real bug and has `expect`: `path`, `category`, `startLine` and `endLine` (the bug range), `side` (`new`, or `old`
  when the bug is a deleted line), `quote` (the buggy line as the model quotes it) and `severity` (what the scripted model files).
- A `Clean` case is the twin of a Flag case with the same `pairId`: the code fixed, or a benign lookalike. Any finding of it that
  ends in a blocked gate is a false positive.
- The pre-existing case keeps its bug in unchanged context lines. The anchor resolves context lines on the new side, so the funnel shows
  it anchored by context. FindingCategory has no concurrency value: concurrency bugs are filed as `bug`.

## Funnel stages, in order (`EvalStage`)

`found` (a finding on the expected path and category), `anchored` (its range overlaps the expected range on the expected side),
`survived_filter`, `survived_verify`, `blocked_gate` (gate state blocked and the finding is among the blocking findings). A row records
`reached` per stage and `lostAt`, the first stage not reached. The scripted model loses one case at each stage on purpose
(see `ScriptedModel.ts`); it is not a quality claim.

## Floors (`Floors.ts`, `Floors.stored.ts`)

`floorsFrom(runs)` takes the per-stage minimum of the totals over the runs, and the MAXIMUM of false positives (lower is better).
`belowFloor(funnel, floors)` lists each stage under its floor and a false-positive count over its ceiling. The committed floors are in
`Floors.stored.ts`; the test fails when the funnel drops below them. The scripted pipeline is deterministic, so two runs are equal.

## Add a case or update floors

1. Add a Flag and its Clean twin to a file in `cases/` (a new group file needs an entry in `cases/index.ts`). Add its canned
   answers, if any, to `ScriptedModel.ts`, and its expected `lostAt` to the table in `Evals.test.ts`.
2. Run `bun test tests/code-review/evals`. If the totals changed on purpose, update `Floors.stored.ts` by hand and say why.
