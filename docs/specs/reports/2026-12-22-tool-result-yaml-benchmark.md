Status: Built. Size measured; accuracy not measured. The `session`, `attachment_list`, `attachment_read`, issue, worktree and `memory` tools now answer in YAML on the owner's decision, before a live accuracy test.

# Tool results as YAML: size benchmark

## Question

Many tools answer with `JSON.stringify(x, null, 2)` after a short lead sentence (`session`, `file`, `issue`, `memory`, `worktree`). Would YAML be smaller and as easy for a model to read? The `system_reminder` note is already YAML.

## What was built

`yamlText(value)` and `yamlScalar(text)` in `packages/core/src/Yaml.ts` (exported from `@agent-harness/core`). The note's own `yamlScalar` now comes from there.

- `Bun.YAML.stringify` was tried first. It writes multi-line text as one escaped line (`"a\nb"`), so it gives no block text. The writer here is small and its own.
- Multi-line text is a block (`|-`, or `|` when it ends in one newline). A text with control characters, a leading space, a leading tab or a blank last line stays a quoted string, so the data never changes.
- The value is copied through JSON first, so `undefined`, dates and `NaN` follow `JSON.stringify`.
- Keys and plain strings are quoted when they could read as another type (`yes`, `123`, `a: b`).

Test: `tests/core/Yaml.test.ts`. Each of 45 hard strings (and many shapes) must parse back with `Bun.YAML.parse` to the same data as the JSON copy, as a value, as a list item and as a field of a list item. A hostile value (`x\nsecret: injected`) adds no key.

## Benchmark

Script: `bun scripts/BenchToolYaml.ts [db]` (run on a copy of the author's real database, 12 sessions with 5 or more settled turns). It builds the same wire shapes as `readResultWire` and `historyResultWire` from the stored messages, then writes each as pretty JSON and as YAML. Tokens are the repository's own estimate (`denseTextTokens`), not a model tokenizer.

| Case | Cases | JSON chars | YAML chars | Chars saved | JSON tokens | YAML tokens | Tokens saved | Round trip |
|---|---|---|---|---|---|---|---|---|
| read turn_full x5 | 12 | 507906 | 460337 | 9.4% | 181959 | 158260 | 13.0% | all equal |
| read turn_edges x20 | 12 | 266345 | 264922 | 0.5% | 89607 | 80842 | 9.8% | all equal |
| search hits x10 | 12 | 44201 | 39203 | 11.3% | 19531 | 16475 | 15.6% | all equal |

All 36 cases: 291097 to 255577 estimated tokens, 12.2% saved. Per case the saving runs from -1.6% (YAML larger) to 25.4%.

## Reading the result

- The gain is real but modest: about one eighth of the tokens. It is not large enough to justify a change on its own.
- The saving comes from block text and from no quotes and commas. A tool call `input` stays an escaped JSON string inside the text (the tool already makes it a string), so it does not shrink.
- Edges save little in characters (0.5%) because the messages are short; the token estimate still drops because JSON punctuation is dense.

## Not measured

- Whether a model reads, quotes and copies ids from YAML as well as from JSON. That needs a live test with real models on the same results (the live tier). Until it passes, no tool changes format, and `docs/specs/reports/` needs that report under the Evidence gate before any tool text changes.
- Real tokenizer counts for the target models.

## Decision

The owner chose to switch the tools without waiting for the live test. The tools that answer in YAML now: `session` (search and read), `attachment_list`, `attachment_read`, the issue tools, the worktree tools and `memory` (search and read). The lead sentence and the tool descriptions did not change. `statementsIn` reads YAML and the older JSON.

Still open: a live comparison of JSON and YAML on `session` reads (question answering, id copying). If YAML does worse there, revert the call sites to `JSON.stringify(x, null, 2)`; `yamlText` stays.
