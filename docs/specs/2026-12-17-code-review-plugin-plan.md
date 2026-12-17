# Code-review plugin: plan

Status: Plan. Slice 1 (steps cr0 to cr4) is built as the package `packages/plugin-code-review`, and the merge gate of [the keep list](2026-12-17-pr-review-merge-gate-keep-list.md) (depths, gate, waiver, memory, verification, posting planner; steps s0 to s7) is built on it; step cr5 (the reviewer agent) is built; cr6 (the operations aspect), cr7 and cr8 are still open, and no real GitHub posting or network call exists. Source of the ideas: [the Open Code Review investigation](2026-12-17-open-code-review-investigation.md).

## Goal

A plugin that reviews a change the way `ocr` does, but on our platform. The reviewing model is one of our agents. The plugin owns the review state: the lifecycle, the files, the findings and the triage. It does not run git and it does not call a model itself.

What we take from `ocr`: the coverage manifest, anchoring by `existing_code`, the "confirmed findings" memory, a conservative filter, severity routing and idempotent posting. What we change: findings are plugin data (so the public API, change events and reactions work with no new code), and a finding has a triage state that survives.

## Where it fits

| Need | Existing part we use |
|---|---|
| Durable state | `ctx.data` collections, table tier, scopes `project` and `session`, `api: read_write` (docs/PLUGIN_DATA.md) |
| The reviewing model | an agent (`pr-reviewer`, shipped file in `config/agents/`) bound to a session, with the tool `review` |
| Reading code | the existing `bash`, `file_read`, `grep`, `glob` tools of the agent |
| UI and CI | the `plugin_data.*` API, the SDK `sdk.pluginData.collection<T>()`, `agha plugin-data` |
| Follow-up actions (post a PR comment, wake an agent) | reactions on a finding change (webhook, automation, `agent_wake`) |
| Side calls with prompts (filter, relocate, summary) | operations: a `review` aspect, prompt ids `op_review_*` (step cr6) |

## State machines

One owner each: a pure function in `packages/plugin-code-review/src/Review.ts`, an `as const` enum, an exhaustive `switch` that ends in `assertNever`. An illegal or stale event returns the same state and `applied: false`.

### Review

```mermaid
stateDiagram-v2
    [*] --> Selecting: start
    Selecting --> Skipped: no file selected
    Selecting --> Running: files selected
    Running --> Running: item settled
    Running --> Complete: all items settled, none failed
    Running --> Partial: all items settled, some failed
    Running --> Failed: all items failed, or run failure
    Running --> Cancelled: cancel
    Complete --> [*]
    Partial --> [*]
    Failed --> [*]
    Skipped --> [*]
    Cancelled --> [*]
```

| State | Event | Guard | Next | Side effect |
|---|---|---|---|---|
| Selecting | `selected` | at least one item selected | Running | items written |
| Selecting | `selected` | none selected | Skipped | |
| Running | `item_settled` | not all items settled | Running | counters move |
| Running | `item_settled` | all settled, none failed | Complete | |
| Running | `item_settled` | all settled, some failed, some completed | Partial | |
| Running | `item_settled` | all settled, all failed | Failed | |
| Running | `run_failed` | none | Failed | class recorded |
| Running | `cancel` | none | Cancelled | open items fail with class `cancelled` |
| terminal | any | none | same | `applied: false` |

The terminal rule is the one in `ocr` (`computeTerminal`), with `cancelled` added as its own terminal state because our caller can cancel a review.

### Item (one file)

`excluded` and `selected` are the two start states. `selected -> dispatched -> completed | failed`; `selected -> reused`; `selected -> failed` (a sweep at finish). A repeat of the same terminal event is a no-op. A failed item with another class is an illegal event.

Failure classes: `provider`, `timeout`, `cancelled`, `configuration`, `input`, `budget`, `panic`, `unknown`.

### Finding

```mermaid
stateDiagram-v2
    [*] --> Pending: filed
    Pending --> Confirmed: triage confirm
    Pending --> Dismissed: triage dismiss
    Pending --> FalsePositive: triage false_positive
    Pending --> Removed: filter proves it wrong
    Confirmed --> Applied: fix applied
    Confirmed --> Dismissed
    Dismissed --> Pending: reopen
    FalsePositive --> Pending: reopen
```

`Applied` and `Removed` are terminal. Dismissed and false-positive findings stay in the data. This is the feedback `ocr` loses.

## Pure parts (no I/O, table-tested)

| Module | What it does |
|---|---|
| `Names.ts` | the enums: states, events, categories, severities, failure classes, tool ops, collection names |
| `Review.ts` | the three reducers and `terminalOf(items)` |
| `Select.ts` | the gate ladder of `ocr`: binary, secret path, user exclude, user include, extension, default path, deleted, too large |
| `Anchor.ts` | `resolveLines(existing_code, diff, fileContent)`: new side, new side without blanks, old side, whole file; lines 0 and 0 when nothing matches |
| `Dedupe.ts` | `fingerprintOf(finding)` and `sameFinding(a, b)`: same path, same category, line ranges that overlap, or the same fingerprint of the normalised `existing_code` |
| `Confirmed.ts` | the `<confirmed_findings>` block for the next round, with the `ocr` length cuts |
| `Report.ts` | the Markdown report: severity order, file-level section for 0/0 findings, coverage line |

## Data

Three collections, `tier: table`, scopes `["project", "session"]`, `api: read_write`, `schema_version: 1`. The plugin name is `code-review`. Table names: `plg_code-review__...` become `plg_code_review__reviews`, `__items` and `__findings`.

| Collection | Fields (indexed first) |
|---|---|
| `reviews` | `state`, `mode`, `base`, `head`, `title`, `background`, `effort`, `terminal`, `run_failure` |
| `items` | `review_id`, `path`, `state`, `failure_class`, `reason`, `fingerprint`, `diff` (text, capped) |
| `findings` | `review_id`, `path`, `state`, `severity`, `category`, `start_line`, `end_line`, `content`, `existing_code`, `suggestion_code`, `fingerprint`, `round`, `note` |

Writes go only through the collection handle. Every write leaves a change event, so a reaction on `findings` create is the way to post a PR comment.

## The tool: `review`

One tool with an `op`, as in `file_read` and `issue_read`. Access `write`. It is for the reviewing agent and for the person's own agent.

| Op | Arguments | Does |
|---|---|---|
| `start` | `mode`, `base`, `head`, `title?`, `background?`, `effort?`, `files[]` (`path`, `status`, `diff`, `size`) | runs the gates, writes the review and the items, moves to Running or Skipped |
| `read` | `review_id`, `path?` | review, items, findings and the confirmed block |
| `file` | `review_id`, `findings[]` | anchors each finding, drops a duplicate, writes the rest |
| `done` | `review_id`, `path`, `state` (`DONE` or `FAILED`), `reason?`, `failure_class?` | settles one item |
| `triage` | `finding_id`, `state`, `note?` | moves a finding |
| `finish` | `review_id` | settles open items as failed and computes the terminal state |

A tool error never ends the turn. The answer for a bad argument names the field.

## Steps

| Step | Slice | Done when |
|---|---|---|
| cr0 | Names and the reducers, with tables | `tests/code-review/Review.test.ts` passes |
| cr1 | Select, Anchor, Dedupe, Confirmed, Report | one test file each, cases in tables |
| cr2 | Manifests and the plugin (`definePlugin`, `inject: ["data", "tools"]`) | the manifests parse; a review round-trips in a host |
| cr3 | The tool `review` | the ops run against a host with the data row |
| cr4 | Registration, docs, report | `BUNDLED_MODULES`, `config/plugins.desktop.yaml`, `docs/CODE_REVIEW.md`, the report, `CHANGELOG.md` |
| cr5 | The shipped agent `pr-reviewer` and its rules | agent file loads; a benchmark report before the text is final |
| cr6 | Operations: aspect `review` with `filter`, `relocate`, `summary` and the prompts `op_review_*` | the filter removes only what the diff proves wrong |
| cr7 | Delegate mode: the tool gives rules and a coverage report, the host model reviews | covered by a golden step |
| cr8 | Posting: a reaction action that posts inline comments with an id marker, a sticky summary and severity routing | idempotent on retry |

## Decisions (defaulted, change on review)

1. The plugin never runs git. The caller sends the file list and diffs in `start`. This keeps the plugin free of a process dependency and testable.
2. No similarity model in dedupe. Path, category, line overlap and a fingerprint are enough, and they are exact.
3. `cancelled` is a terminal state of a review, unlike `ocr`.
4. Operations come after the data slice (cr6), because the operations table is a core file with guards, settings and a catalogue. Slice 1 needs no core change.
5. The agent text and the tool description are new guarded text. They get a report that says no benchmark was run, as earlier new tools did, until a benchmark exists.

## Open questions

- Should `start` accept a `session_id` so a review belongs to the chat that asked for it, or only a project?
- Does the app need a Reviews pane now, or is the API enough for slice 1?
