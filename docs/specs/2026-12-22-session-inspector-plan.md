# Session inspector: see what a session sent and did, in the right sidebar

Status: Built (`packages/sessions/src/services/SessionInspect.ts`, `apps/agent-harness-app/src/features/inspect/InspectPanel.tsx`; full-screen Trace Explorer in `apps/agent-harness-app/src/screens/traces/TraceScreen.tsx`).

## Why

To find out why session `c2d60921` used `bash` so much, the system prompt and the tools offered had to be read from the code. The database does not hold them: the stored system message is empty and the tool declarations are not stored. There is also no view of a session's steps (model calls, tool calls, tokens, cost) inside the app.

Pi Roam has a pane for this (read from `earendil-works/pi`, `apps/roam/plugins/debug`, "Session Info"). It is a pane beside the conversation with six sections: Overview, Trace, Prompt, Context, Tasks and Data. It only reads. Its key choice: the system prompt and the tool declarations are stored in the conversation as entries (a baseline plus later changes), so the Prompt section replays what was sent, never a fresh render.

## What Roam does, and what we take

| Roam section | Content | Ours |
|---|---|---|
| Overview | session id, model, storage, worker process, usage and cost per model and tool | Take: session, agent, model, turns, usage and cost per model and tool (from `session_message_usage`). No worker process. |
| Trace | per run, a waterfall of model calls (tokens in, cached, out, cost, stop reason), tool calls and nested calls; markers for prompt changes, compactions, resets; a chart of input vs cached tokens | Take: waterfall of model and tool calls per turn, markers for prompt changes and compactions. The cache chart is optional (step i4). |
| Prompt | the system prompt in effect, section by section, "Copy the prompt"; the declared tools with their schemas | Take, after step i1 records it. |
| Context | what the next request sends, by part, beside the provider's count of the last request | Take: reuse `session_message_context` and `measureSessionContext`. |
| Tasks, Data | live task graph; raw stored entries | Later. |

## Facts (checked in the code)

- `session_message_context` holds, per model step, the token components by kind (`skill`, `system`, `user`, `file`, `assistant`, `tool_call`, `tool_result`, and so on). It is written by `recordContext` in `packages/sessions/src/Usage.ts`. `measureSessionContext` (`packages/sessions/src/services/SessionContext.ts`) reads it; its `notRecorded` list says `system`, `skill` and `tool_definition` after a compaction.
- `session_message_usage` holds per step the model, provider, stop reason, tokens, latency, cost.
- `session_turn_traces` points to one JSONL trace per turn (the `TraceWriter`), with spans for model and tool calls. Step i2 checks whether it has the tool-call durations; if it does not, i2 adds what is missing.
- The right sidebar is `apps/agent-harness-app/src/features/surfaces/RightSidebar.tsx`, with its state in `RightSidebarState.ts`. `features/git/GitPanel.tsx` is the pattern for a panel with sub-tabs, a `role="tablist"` and `app-tab` buttons.
- App chrome geometry rules apply (`AGENTS.md`, "App chrome geometry": `--chrome-height`, `--chrome-control-height`).

## Design

### Storage: the prompt snapshot (step i1)

At each model step the engine already knows the system parts and the tool declarations (it builds `components` from them). Store them once per distinct content:

- Table `session_prompt_snapshots`: `digest` (sha256 of the canonical JSON), `tenant`, `system_parts` (JSON: kind, name, text, in order), `tools` (JSON: name, description, parameters), `created_at`. Key: (`tenant`, `digest`). The same prompt is stored once, not once per step.
- Column `prompt_digest` on `session_message_context`: the snapshot the step used. Null for steps recorded before this change.
- A step whose digest differs from the previous step of the turn is a "prompt change" (a marker in the trace).

Following the naming rule in AGENTS.md: snake_case columns, camelCase record fields, an entity in `packages/storage/src/orm/mikro/Entities*.ts`, a migration, and a repository method. A secret never reaches the prompt (the prompt rules forbid it), and snapshots follow the retention of the session (deleted with it).

### Read API (step i2)

One read, `inspect_session`, in `packages/protocol/src/methods/Sessions.ts` with its host method in `packages/host/src/methods/Sessions.ts` and a service in `packages/sessions/src/services/`. It uses the same permission as `measure_session_context`. It returns for a session and a timeline:

- `session`: id, title, agent, session type, created, the model of the last turn.
- `turns[]`: id, state, model, started, ended, duration, tokens, cost, and `steps[]`:
  - step number, purpose, model, provider, stop reason, latency, tokens (in, cache read, cache write, out), cost;
  - `components[]` (from `session_message_context`);
  - `prompt_digest`;
  - `calls[]`: tool name, start, end, ok or error, argument size (from the trace blob or the messages).
- `totals`: usage and cost by model and by tool.

A second read, `get_prompt_snapshot(digest)`, returns the system parts and tool declarations (it can be large, so it is not in `inspect_session`). Regenerate the OpenAPI file (`packages/protocol/generated/openapi.json`) with the repo's script; never edit it by hand. Add the kind to the kinds table (`core/src/ai/Kinds.ts`) and the method names to the shared constants (AGENTS.md, "Shared constants").

### App (steps i3 to i5)

An "Inspect" tab in the right sidebar, next to the Git panel, for the open session. State in `RightSidebarState.ts` as one enum (`InspectSection`: Overview, Trace, Prompt, Context) in the existing pattern; the chosen section and turn are kept per session while the app runs. Data through `useClient()` and TanStack Query, keys in `keys` in `src/client/Query.ts`, refetch while the session is running (the existing invalidation path for session events), and a Refresh button.

| Section | Step | Content |
|---|---|---|
| Overview | i3 | the session facts, usage and cost by model and by tool |
| Context | i3 | the components of the last request as a bar and a table, the provider's count next to the estimate |
| Trace | i4 | newest turn first; per step a row with the model call and its tool calls on a time axis; tokens, cost, stop reason; markers for a prompt change and a compaction; "Show raw" for one step |
| Prompt | i5 | the system parts in order, each with its kind and token estimate; the tool declarations with description and schema; "Copy the prompt"; a note "recorded when the step ran"; a message for old steps that have no snapshot |

The tab shows text that is private to the session (the prompt). It is behind the same permission as the context measure, and it says so when the permission is missing.

## Steps

| Step | Deps | What | Acceptance |
|---|---|---|---|
| i1 | none | Record and store prompt snapshots (table, column, entity, migration, repository, recording at the model-call boundary, digest, dedupe, deletion with the session). | A turn with 3 steps and one prompt stores one snapshot and 3 `prompt_digest` values; a changed tool list gives a second snapshot; a unit test for each; old rows read as null. |
| i2 | i1 | `inspect_session` and `get_prompt_snapshot`: protocol, host method, service, generated OpenAPI, kinds table, tests. | A session with 2 turns returns its steps in order with usage, components, digest and calls; a missing permission is refused; a missing snapshot is a clear error. |
| i3 | i2 | The Inspect tab shell, client queries, demo-world backend, Overview and Context sections, `docs/APP.md`. | The tab opens and closes with the other right sidebar tabs; the demo world shows both sections; geometry follows the chrome tokens; axe test passes. |
| i4 | i3 | Trace section. | The demo world shows a turn with 2 model calls and 3 tool calls; a prompt change marker; "Show raw" opens one step. |
| i5 | i3 | Prompt section. | The demo world shows the parts and the tools; "Copy the prompt" copies the text; a step without a snapshot shows the note. |

i4 and i5 both depend on i3 and own different files; the shell file (`InspectPanel.tsx`) belongs to i3 only, and the section files to their own step.

## Acceptance for the whole plan

- In the real app, after a new turn, the Inspect tab shows that turn's system prompt and tool list, and they match what the model was sent.
- `bun run golden` passes for the files this plan touches (known failures on `dev` are listed in the final report).
- No new entry in `tests/guards/ratchet-exceptions.json` (the lists may only shrink).
- `docs/APP.md` and a page of `docs/` describe the tab and the stored snapshot, and `bun run docs:check` passes.

## Pending (not in the swarm)

- A look at the tab in the running desktop app (the owner runs the app).
- The prompt text change that the inspector helps to verify: `2026-12-22-prompt-names-file-tools-plan.md`.

## Later

Tasks and Data sections (our nearest data: `session_jobs`), the input vs cached chart in the Trace section, and an export of a turn's trace as a file.
