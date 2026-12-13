# CLI implementation plan: closing the gaps of the inventory

Status: plan, built on branch `feature/cli-gaps` (2026-12-08, from `main` at `3f01b37a`): steps c0 to c7 are done and the final stage (typecheck, guards, docs check, full suite) is run separately. The how-it-works text moved into [../CLI.md](../CLI.md): the Commands table is generated from the command table, and the flags, `--on-approval`, pagination, `@last`, aliases, grouped help, completion for bash, zsh, fish and pwsh, watch commands and exit codes 0 to 10 and 130 are described there. Not built, with the reason: `admin shutdown` (no SDK method for the REST route), `tokens` (no protocol method), `run` and `chat` with `--local` (no live feed in the in-process host), value completion (the scripts are static). Pending gates (not run): a real running host smoke of each command group, live model providers, and the `agha` binary on macOS and Linux. The scope is [CLI_GAP_INVENTORY.md](CLI_GAP_INVENTORY.md) (every row, the command tree in its section 4, the recipe in its section 7, the phased list in its section 8); this plan turned it into swarm steps with file ownership, so parallel agents never edit the same file. The CLI is `apps/agent-harness-cli`; it imports only the SDK and the protocol package.

## 1. Decisions (the inventory's open questions, answered)

1. The CLI becomes a full management tool: every harness method gets a command, P1 to P3, except what needs a protocol change.
2. `--agent` on `run` and `chat` sends the catalogue binding (`agent`); the old reference stays as `--agent-ref`. A behaviour change, documented.
3. A headless run (no TTY, no `--yes`) with an unanswered approval ask **fails** with a distinct non-zero exit code instead of denying silently; `--on-approval ask|yes|no|fail|wait` chooses (default `ask` on a TTY, `fail` without one).
4. `approvals wait` first verifies in code and with a fake that `approvals.watch` pushes; if it does not, it polls `approvals.waiting` (`--interval`).
5. Following a running turn: `turns follow <sid> <turn>` with the alias `follow <sid>`; `attach` keeps meaning file upload.
6. The model catalogue is `models catalogue show|apply|test` if the dispatcher allows `models` to take both an address and subcommands, else `model-catalogue ...`; the step reads `Table.ts` and decides.
7. `sessions tail <id>` is built from `sessions.watch` plus `turns.follow`; no new protocol method. `memory watch` has no `after` cursor: accept gaps, document it.
8. Transcription uses whatever the server route accepts (`/api/v1/ai/audio/transcriptions`: multipart or JSON; the step reads the route and the SDK); the SDK is extended if needed.
9. The Commands table of `docs/CLI.md` is generated from the command table and checked by a test.
10. `ai` commands are P2 and run in parallel with the harness commands.
11. No protocol or host change anywhere in this plan; a command that needs one is listed in the final report instead.

## 2. Rules that make parallel work safe

- `Table.ts`, `docs/CLI.md`'s table and `tests/cli/Commands.test.ts` are the usual merge conflicts. Step **c0** removes them: it creates and registers a stub file for EVERY command group (so later steps only fill their own files and never touch `Table.ts`), turns the tests into an aggregator of per-group `ROWS` files (`tests/cli/rows/<Group>.rows.ts`), and generates the doc table.
- Each later step owns the files named in its row and nothing else; shared helpers are only changed in c0.
- Naming and flags follow the inventory's section 7: `ctx.print(value, humanFn)`, `UsageError` for local validation, `--yes` on destructive commands, `--json` returns the SDK result unchanged, kebab-case flags, wire constants imported from `@agent-harness/protocol`, no entries added to `tests/guards/ratchet-exceptions.json`. `--files` is a global flag: do not name a body flag `--file` (use `--in` or `--from`).
- Every command gets one `ROWS` entry (argv, scripted answer, expected method and snake_case wire params, human substrings, json subset) and one line in the help table; destructive ones a declined-confirm test.

## 3. Steps

| # | Step | Owns | Scope (from the inventory) | Depends on |
|---|---|---|---|---|
| c0 | **Foundations** | `src/Io.ts`/`Input.ts`, `Page.ts`, `Watch.ts`, `Command.ts`, `Main.ts`, `Exit.ts`, `Table.ts`, all group stubs, `tests/cli` aggregator, `scripts/CheckDocs.ts` or a CLI doc test | `<file\|->` input and `--out` helper; `--limit --cursor --all` and the `more:` note on every existing list (files, memory, approvals, models, commands, tombstones); a JSON-lines watch helper with cursor, abort and exit codes; global `--quiet/-q`, `--no-input`; exit codes for 408, 429, 503, 504; stubs and registration of every new group; per-group rows; generated Commands table in `docs/CLI.md` plus its check. Waves: helpers, then global flags, then stubs and the test aggregator, then the doc generation. | none |
| c1 | **Sessions, turns, queue, run** | `commands/Sessions.ts`, `Turns.ts`, `Queue.ts`, `Run.ts`, `src/Turn.ts`, the chat REPL | `sessions new/update/settings/agent/children/summaries/context/usage/workspace/timelines/transcript/regenerate/edit` and the filters of `sessions ls`; complete the partials (`update`: timeline, labels, empty title; `settings set`: keys, `--replace`, `--expected-version`, `--in`; `regenerate`: chosen turn, timeline, instructions, follow); `turns ls/show/follow/wait/cancel/steer/calls`, `follow` alias; `queue ls/rm/promote/edit`; `feedback rate/show/rm`; `run` and `chat`: `--timeline --model --reasoning --set --instructions --idempotency-key --metadata --detach --on-approval --timeout --output --continue`, `--agent` change; the REPL routes any `/name` line to `commands.run`. | c0 |
| c2 | **Extensibility and catalogue** | `commands/Agents.ts`, `Skills.ts`, `Tools.ts`, `Mcp.ts`, `Marketplace.ts`, `Plugins.ts`, `Types.ts`, `Prompts.ts`, `Commands.ts`, `Models.ts` | `agents ls/show/save/rm/import/export`; `skills ls/show/export`; `tools ls/show`; `plugins ls`; `mcp ls/connect/disconnect/rm/loading`; `marketplace ls/inspect/add/update/rm/enable/disable/upload`; `session-types ls/show` and `settings show/set/versions`; `prompts ls/show/set/reset`; `commands show/save/rm/import/export`; `models catalogue show/apply/test`. | c0 |
| c3 | **Observability and operations** | `commands/Usage.ts`, `Trace.ts`, `Jobs.ts`, `Folders.ts`, `Admin.ts`, `Info.ts` | `usage` with every filter and `usage active`; `trace read/show/session` (ndjson to stdout or `--out`); `jobs ls/show/cancel`; `folders ls/add/rm`; `admin drain/files collect/shutdown`; `health`, `info`/`version --server`; `explain --session --call`; `files read --units` paging. | c0 |
| c4 | **Search and memory** | `commands/Memory.ts`, `History.ts`, `Search.ts` | full filters for `search` and the history search; `sessions read` (hit path, units); `memory labels ls/add/edit/rm`, `members`, `import`, `tag`, `export --all`, `--tags-mode`, `--clear-tags`, tombstone flags, `--timeline`, stdin on `memory add`. | c0 |
| c5 | **Watch and wait** | `commands/Watch.ts` | verify `approvals.watch` push, then `approvals watch/wait` (`--timeout --count`, polling fallback); `sessions watch`, `sessions tail <id> [--from-start]`; `jobs watch/wait`; `memory watch` (gaps documented); `host events`; Ctrl-C and reconnect flags (`--reconnect-attempts --no-reconnect`). | c0 |
| c6 | **AI commands** | `commands/Ai.ts`, the SDK `src/Ai.ts` only if a route needs it | fix Ctrl-C and `--json --stream` on `ai chat`; `ai call` (any kind by id from `capabilities`), `embed`, `rerank`, `decide`, `extract`, `responses`, `messages`, `image`, `video` (job wait), `speech`, `transcribe`, `--kind` filter on `ai models`, `generation --content`, `--in` and `--out`. | c0 |
| c7 | **Polish and coverage** | `docs/CLI.md` prose, help text, `tests/cli` extras | `examples:` blocks for every command (today 12 of 49), grouped help, `@last` ids, uniform `--yes`, `--token-file`, shell completion for the new groups, aliases (`rename`, `close`, `reopen`), tests for the untested commands, `docs/CLI.md` and the inventory's status line set to what was built. | c1 to c6 |
| final | Typecheck, guards, docs check, `bun test tests/cli`, then one full `bun test`; fix rounds (max 3). | all | all |

Parallel waves: c0, then [c1, c2, c3, c4, c5, c6], then c7, then the final stage.

## 4. Acceptance (checked in the final stage, with tests and grep)

- Every one of the 144 harness methods that the inventory marks missing or partial and that this plan scopes has a command, or is listed in the final report with the reason; the inventory's counts are updated in its status line.
- Every command has a `ROWS` test entry and an `examples:` block; `docs/CLI.md`'s table equals the command table (a test).
- Lists paginate (`--limit --cursor --all`); destructive commands confirm or take `--yes`; `--json` output is the SDK result.
- Headless runs fail on an unanswered approval with the documented exit code; Ctrl-C aborts the current call and exits 130.
- Typecheck, guards, docs check and the full suite pass; no entry added to the ratchet list.

## 5. Execution

Light mode (scoped tests per subtask; everything run once in the final stage, up to 3 fix rounds), worktree `feature/cli-gaps`, 10-minute read-only timer, no live checks, nothing merged into `main` without your go. Pending gates: the CLI against a real running host (a manual smoke of each group), the `agha` binary on macOS and Linux.
