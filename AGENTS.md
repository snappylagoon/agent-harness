# AGENTS.md

## Naming rule

| Layer | Spelling | Examples |
|---|---|---|
| Database tables, columns, indexes | snake_case | `session_turn_edges`, `turn_id`, `embedded_at` |
| TypeScript record fields and functions | camelCase | `turnId`, `embeddedAt` |
| TypeScript types, enums, classes | PascalCase | `SessionTurnEdge` |
| Tool names, tool arguments, wire enum values | snake_case | `session_search`, `turn_edges`, `final_answer` |
| OpenRouter-shaped wire objects (`ChatRequest`, `ChatResult`, `ChatStreamChunk`, the inputs and outputs of the provider converters) | snake_case, also in TypeScript | `max_completion_tokens`, `tool_calls`, `reasoning_details`, `cache_control` |
| Operation prompt ids (registry keys, `config/prompts/` file names, `AiPrompt.name`) | `op_` + the operation in snake_case | `op_summarize`, `op_turn_summary`, `op_memory_resolve` |

Entities map camelCase fields to snake_case columns one by one (`packages/storage/src/orm/mikro/Entities*.ts`).

## Tests: short and focused

- One behaviour per scenario or test. Minimal set-up: reuse the existing steps and worlds before adding new ones.
- Cases of one rule go in a table (a Scenario Outline with Examples, or a table-driven test), not in one long scenario each.
- Do not repeat an assertion that another test already makes. A few lines at the repository or function level beat a long end-to-end scenario when they prove the same thing.
- When a feature is removed, delete its tests, steps and fixtures (never skip or comment them out).

## Shared constants and ratchet guards

- Wire strings have one home: `AiErrorCode` (`core/src/ErrorCodes.ts`), `AiAgentEventKind` and `SessionEventKind`, the operations table (`core/src/operations/Names.ts`), `mcpToolName` (`core/src/McpNames.ts`), `SearchMode` (`core/src/SearchMode.ts`), the kinds table (`core/src/ai/Kinds.ts`: kind ids and the paths under `/api/v1/ai`). Import them; do not write the literal.
- `tests/guards` scans the sources for a stray literal, a second definition of a shared helper, and a repeated BDD step text. The exceptions that existed are in `tests/guards/ratchet-exceptions.json`; the list may only shrink: fix a site, then lower its count there. Run them with `bun run test:guards`.

## Evidence gate

- A change to the system prompt (`config/system_prompt.md`, an agent's instructions or prompt file), a tool description (for example `bashDescription`), the meter line or a note's fixed text needs a benchmark report in `docs/specs/reports/` first.
- Each guarded text has a row in `tests/guards/evidence-gate.json` (`id`, `kind`, `sha256`, `report`). Rows are only added; a hash changes only together with the path of a report that exists. `tests/guards/EvidenceGate.test.ts` fails with "text changed: update the row hash and name the benchmark report" otherwise. `bun run test:guards` runs it.

## Running commands: visible progress, no stale waits

Applies to people and agents alike. No invisible commands that only show a result at the end, and no silent hangs.

- **Stream progress.** A test run, benchmark or script that can take more than about 20 seconds prints a line per step (or per N items) with the elapsed seconds. Use the verbose test reporter.
- **Run long commands in the background, with a log.** Redirect output to a log file and read its tail every 30 to 60 seconds, saying what it is doing. Never block on one foreground command for minutes.
- **Every command has a timeout.** Benchmarks, container steps and waits also carry an internal timeout that prints `STALE: <step>` and exits non-zero instead of hanging.
- **Detect stale commands.** A log that has not grown for 2 minutes means the command is stale: stop it, report it, and change approach. Do not wait on it, and do not stop unrelated processes.
- **Never poll a file that may never appear.** A wait loop checks a condition that can become true and has a timeout.
- **Clean up what you start.** Containers, servers and background processes are named for the task (for example `agent-harness-test-pgvector-<id>`), removed when done, even on failure, and never touch ones you did not start.
- **Run one full `bun test` at a time.** The PostgreSQL scenarios use an embedded server and clash with a second concurrent run.
- **Report staleness.** The final report says which step, if any, went stale and how it was handled.

## Syncthing

The checkout may be synced with Syncthing (a `.stfolder` in the root). `.stignore` is per device and not tracked (`.gitignore` lists it); it mirrors `.gitignore` and the nested ones in Syncthing's syntax (`//` comments, no trailing slash). Add a pattern to both, `tests/guards/StIgnoreMirrorsGitIgnore.test.ts` checks the root ones where the file exists. `.git` is not ignored by it: two devices writing one `.git` can corrupt the repository.

## Docs and specs

- `docs/` is documentation: it describes what is built and how to use it, and is kept true by `bun run docs:check`. A page changes with the code it describes.
- `docs/specs/` holds plans, decision records, investigations, research and dated reports (see `docs/specs/README.md`). A spec starts with a `Status:` line. When a plan is built, the how-it-works text moves into a page of `docs/` and the spec's status says what was built.
- A new doc is added to the index in `docs/README.md`, a new spec to the one in `docs/specs/README.md`.
