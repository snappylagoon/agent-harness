# Prompt snapshots

A prompt snapshot is the text a model call was sent besides the messages: the system parts and the tool definitions.
The context measure (`sessions.context.measure`) says how big each part was. The snapshot says what each part said.
The Inspect tab of the right sidebar reads these snapshots (step i2 of the [session inspector plan](specs/2026-12-22-session-inspector-plan.md)).

## What is stored

| Where | What |
|---|---|
| Table `session_prompt_snapshots` | `tenant`, `digest`, `system_parts`, `tools`, `created_at`. The key is `(tenant, digest)`. |
| Column `session_message_context.prompt_digest` | Text, nullable. It names the snapshot of that model call. |

- `system_parts` is a JSON list of `{ kind, name, text }` (an `AiSystemPart`, `core/src/ContextComposition.ts`).
- `tools` is a JSON list of the tool definitions as sent: `{ name, description, parameters }` (`AiToolSchema`).
- `digest` is the SHA-256 of the canonical JSON of the system parts and the tools. Canonical means keys sorted at every level.
- A snapshot is stored once for each distinct content. Many steps and many sessions of one tenant can name the same digest.
- A step recorded before this change has `prompt_digest` null. It reads as "not recorded". It is never filled afterwards.
- The table and the column are added to an existing store on start, as the other additions are (docs/STORAGE.md). `SCHEMA_VERSION` does not change.

## How it is recorded

1. `callModel` (`agent/src/engine/ModelCall.ts`) emits `AiModelRequestedEvent`. The event carries `systemParts` (from the call options) and `context.tools`.
2. `SessionJournal` keeps both with the request. When the model answers, it passes them to `recordUsage` as `RecordUsageInput.prompt` (`{ systemParts, tools }`).
3. `recordUsage` (`sessions/src/Usage.ts`) computes the digest, calls `recordPromptSnapshot` (it does nothing when the snapshot exists), and sets `promptDigest` on the context row of the step.
4. When the request has no components, there is no context row. So there is no digest and no snapshot for that step.
5. A request with no `prompt` (for example the rough estimate of `Drive.ts`, which has no system parts) records no snapshot.

The write is in the same transaction as the usage rows. A rolled back step leaves no snapshot.

## Repository methods

`ISessionUsageRepository` (`sessions/src/repositories/Usage.ts`):

| Method | What it does |
|---|---|
| `recordPromptSnapshot(snapshot)` | Inserts the snapshot. A second call with the same `(tenant, digest)` writes nothing. |
| `promptSnapshot(tenant, digest)` | Returns the snapshot, or null. |

The record is `SessionPromptSnapshot` (`tenant`, `digest`, `systemParts`, `tools`, `createdAt`). Fields are camelCase in TypeScript and snake_case in the database.

## Deletion

Deleting a session deletes its `session_message_context` rows. Then it deletes the snapshots of that tenant that no remaining context row names.
A snapshot that another session still uses stays. The usage ledger tables keep their rows, as before (docs/STORAGE.md).

## Read

- `getPromptSnapshot({ caller, sessionId, digest })` returns `{ digest, systemParts, tools, createdAt }` of the snapshot of the session's tenant. A digest with no snapshot gives `prompt_snapshot_not_found` (`AiErrorCode.PromptSnapshotNotFound`).
- `inspectSession({ caller, sessionId, timelineId? })` returns the session, its turns (oldest first) and, per turn, its cost by category and its steps (the turn's own model calls) in order: usage, cost, `components`, `promptDigest` (null for a step recorded before snapshots) and `calls`. `otherCalls` lists the calls the turn caused beside its steps (context preparation, compaction, summaries, memory, embeddings, title and the rest). Totals are given by model (every call) and by tool.
- `calls` come from the stored messages, not from the trace blob, so they exist when no trace store is configured. Each call is a `tool_use` part of the step's assistant message, matched by id to its `tool_result`: `toolName`, `argumentBytes` (the size of the JSON arguments), `outcome` (`ok`, `error` or `no_result`) and the message times (`startedAt` is the assistant message time, `endedAt` the result message time; null when the row has none).
- Both read through `withReadEnv`.

## Privacy

- The text is stored as it was sent. The prompt rules forbid secrets in a prompt, so a snapshot holds none by design. The store does not redact it.
- A snapshot is private to its session. The read methods `inspectSession` and `getPromptSnapshot` need the same permission as the context measure (`view`; a caller who may not view gets `session_not_found`).
- A person who can read the database file can read the snapshots. Treat the file as you treat the messages.

## Reading

- `sessions.inspect` (`GET /sessions/{session_id}/inspect`) gives the steps of a timeline with each step's `prompt_digest`. It does not carry the text.
- `sessions.prompt_snapshot.get` (`GET /sessions/{session_id}/prompt-snapshots/{digest}`) gives the system parts and the tool declarations of one digest. An unknown digest is `prompt_snapshot_not_found` (404). Both methods need the scope `sessions:read` and the session `view` permission.
- The Inspect tab (docs/APP.md) shows the Overview and Context sections from `sessions.inspect`; its Prompt section shows the snapshot of the chosen turn.
- The demo world answers both from a fixed fixture (`apps/agent-harness-app/src/demo/Admin.ts`).

## In the app

The Prompt section of the Inspect tab reads the digest of the last step of the chosen turn and loads its snapshot with `sessions.prompt_snapshot.get`. It shows the system parts in order with a token estimate, the tool declarations with their schema, and a **Copy the prompt** button. A step with no digest ran before prompts were recorded: the section says so. The app never loads the same digest twice, because a snapshot does not change.
