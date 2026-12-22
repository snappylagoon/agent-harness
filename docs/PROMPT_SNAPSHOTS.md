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

## Privacy

- The text is stored as it was sent. The prompt rules forbid secrets in a prompt, so a snapshot holds none by design. The store does not redact it.
- A snapshot is private to its session. Once the read API of step i2 exists, it needs the same permission as the context measure.
- A person who can read the database file can read the snapshots. Treat the file as you treat the messages.
