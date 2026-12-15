# agha CLI inventory: harness API, model API, app parity

Status: inventory, built (2026-12-08, branch `feature/cli-gaps`, from `main` at `a7f3664a`). The gaps are closed by [CLI_IMPLEMENTATION_PLAN.md](CLI_IMPLEMENTATION_PLAN.md) steps c0 to c7: the CLI now has 173 commands (the generated Commands table of [../CLI.md](../CLI.md)), every one with an `examples:` block and a test row. The counts below are the inventory as found, before the work. Still missing, and why: `admin shutdown` (the SDK has no method for the REST route `POST /api/v1/harness/shutdown`, a route outside the method catalogue), `tokens` (no `tokens.*` method in the protocol), `run` and `chat` with `--local` (the in-process host keeps no live feed), completion of values such as ids (the scripts are static). Pending gates, not run here: a smoke of each command group against a real running host, and the `agha` binary on macOS and Linux. What the CLI does now lives in [../CLI.md](../CLI.md); this page stays as the record of the gaps. The first reading: read by 9 investigators, verified by a skeptic that checked 50+ rows against the code and corrected the count and 8 rows; 144 methods: 26 covered, 25 partial, 93 missing (approximate: counted by the investigators, not computed from the table). Phased plan in section 8; open questions in section 9 (answered in the plan's section 1).

Basis: investigators' read-only findings (sources read, nothing run). The synthesizer did not re-open the repo; every citation is the investigators'. Path prefixes: `P/` = packages/protocol/src/methods, `C/` = apps/agent-harness-cli/src, `A/` = apps/agent-harness-app/src, `SDK/` = apps/agent-harness-client-sdk/src, `T/` = tests/cli.
Status: covered / partial / missing / n/a. Priority: P1 (daily use, scripting blockers), P2, P3, none. Effort: S/M/L.

## 1. State of the CLI

The CLI (about 2600 lines, no dependencies) is a flat command table (`C/Table.ts`) that drives dispatch, `--help`, completion and the `Command` shape (`C/Command.ts:23-42`). It covers the data plane: run and chat with one streamed turn, attach, approvals, files, memory facts, search, session list, show, branch, export and operations, config and doctor, models, profiles, and the four `ai` commands. It covers 26 of 144 harness methods fully and 25 partially (many by a single flag short). Many interactive slash actions are reachable from the CLI as `agha commands run <session> /name ...` (`C/commands/Commands.ts:40`; the actions live in `packages/plugin-commands/src`: Sessions.ts, Turns.ts, Models.ts, Files.ts). Server-side actions that work today: `/rename [title]`, `/archive` (needs `--confirm`), `/restore`, `/label k=v`, `/regenerate` and `/retry` (head turn), `/steer <text>` (mode inject only), `/stop` (cancel), `/model <addr>`, `/reasoning <level>`, `/limits steps <n|off>`, `/approvals <mode>`, `/pwd`. Client-only slash actions (`/edit`, `/usage`, `/context`, `/cost`, `/queue`, `/agent`, `/settings`, `/skills`, `/tools`, `/plugins`, `/labels`, `/trace`, `/delegates`) only answer "done by the app" from the CLI (`C/commands/Commands.ts:50-51`). Also `sessions operations run <id> title.generate --title "x"` sets a person's own title with no model call (`C/commands/Sessions.ts:243-268`). The CLI still lacks the rest of the management plane that the app has: agent binding, the active timeline, multi-label edit and unset, arbitrary session settings (set/unset, `--replace`, `--expected-version`, `--file`), turn control beyond the slash forms (queue, `--mode redirect`, `--reason`, `--clear-queue`, a chosen turn to regenerate, follow from elsewhere), traces, usage and cost, agents, skills, tools, MCP, marketplace, prompt library, session types, model catalogue, folders, jobs, labels, and all five watch subscriptions. Cross-cutting gaps: list commands drop `nextCursor` and have no `--all`, no `--quiet`, no `--no-input`, stdin only for `run -`, no shared helper for file input or watch streams, and `docs/CLI.md` is not checked against the table. The `--agent` flag sends the legacy `agentRef`, not the `agent` binding (`C/commands/Sessions.ts:9-14`, `P/Sessions.ts:63`; confirmed). `help` and `completion` exist as commands (`C/Completion.ts:99,114`).

## Verification

Verified by a skeptic against the code:
- All 144 methods have exactly one row.
- 40+ "missing" rows were checked and are missing, for example sessions.edit_and_regenerate, sessions.timelines, turns.queue.list, usage.report, traces.turn.read.
- 10+ "covered" rows were confirmed.
- The CLI calls only these client methods: approvals.answer/list/waiting; commands.list/run; config.describe/doctor/explain/keys; files.attach/delete/get/list/read/units.read; history.search; memory.admin.* (4 of 5), memory.facts add/edit/get/history/list/remove, memory.search; meta.whoami; models.get/list; operations.catalogue; sessions.branchFromMessage/create/delete/export/get/list/operations.*/transcript; turns.answer/cancel/follow/get/start.

Unverified: the claim that the app calls 126 of 144 methods. The skeptic found 11 more methods with no direct app call site that may go through wrappers: approvals.list, session_types.get, session_types.settings.versions, files.read, memory.facts.get, memory.admin.*, models.get, sessions.export, sessions.operations.get, turns.get, meta.whoami.

## 2. Counts

Methods (protocol) by domain. Duplicates across investigators merged (turns.follow, sessions.watch, sessions.workspace.get, jobs.*, approvals.watch counted once).

| Domain | Methods | Covered | Partial | Missing | N/A |
|---|---|---|---|---|---|
| Sessions (Sessions.ts) | 25 | 7 | 7 | 11 | 0 |
| Turns (Turns.ts) | 18 | 0 | 6 | 12 | 0 |
| Subscriptions other than turns.follow (sessions, approvals, jobs, memory watch; host.events) | 5 | 0 | 0 | 5 | 0 |
| Approvals, files, traces, jobs (non-watch), workspace folders | 18 | 6 | 3 | 9 | 0 |
| Memory, search, history | 20 | 5 | 7 | 8 | 0 |
| Extensibility (agents, prompts, commands, skills, tools, plugins, ui, mcp, marketplace) | 36 | 2 | 0 | 34 | 0 |
| Config, session types, models, usage, catalogue, admin, meta | 22 | 6 | 2 | 14 | 0 |
| **Methods total** | **144** | **26** | **25** | **93** | **0** |

Routes (model API `/api/v1/ai` plus REST shutdown):

| Domain | Routes | Covered | Partial | Missing | N/A |
|---|---|---|---|---|---|
| AI family (27 distinct routes of `V1_ROUTES`, `apps/agent-harness-api/src/v1/Router.ts:57-84`; chat stream and non-stream are one route; reserved kinds are not a route) | 27 | 4 | 4 | 19 | 0 |
| REST `POST /api/v1/harness/shutdown` (separate item; 28 routes including it) | 1 | 0 | 0 | 1 | 0 |

AI routes: chat/completions (stream and non-stream), responses, messages, embeddings, embeddings/models, rerank, rerank/models, systemone, decisions, extractions, images, images/jobs, images/models, images/jobs/{id}, videos, videos/models, videos/{id}, videos/{id}/content, speech, speech/models, transcriptions, transcriptions/models, models, models/{a}/{s}/endpoints, generation, generation/content, capabilities. Covered 4 (chat incl. stream, models, generation, capabilities); partial 4 (the per-kind /models lists for image, video, speech, transcription); missing 19. The earlier count of 29 counted chat twice (stream and non-stream rows) and the reserved-kinds row.

Note: extensibility investigator's summary said 41 methods; its own rows and notes give 36 (agents 6, prompts 4, commands 7, skills 3, tools 2, plugins 1, ui 1, mcp 5, marketplace 7). 36 is used. Sum of domains equals 144.
Matches the script: no-CLI methods prompts.*, commands.get/save/delete/import/export, model_catalogue.* are used by the app; admin.*, jobs.*, memory.facts.members/import, memory.admin.tag, meta.info, history.read, turns.steer, memory.watch, host.events are used by neither (turns.steer: "used by neither" is true only of the protocol method; the app's Steer button is `queue.steer`, and the CLI reaches steering only through `commands run <sid> /steer`).
Corrections to the script's list: approvals.watch and sessions.watch are also unused by the app (the app polls approvals every 3 s, `A/features/approvals/Approvals.ts:44`). turns.feedback.edit is only in the demo backend.

## 3. Full inventory

Missing and partial first inside each table. "Today" = the real command.

### 3.1 Sessions (Sessions.ts)

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| sessions.update | `commands run <sid> /rename [title]`, `/archive --confirm`, `/restore`, `/label k=v`; `sessions operations run <id> title.generate --title "x"` (own title, no model call) | partial | active timeline, multi-label edit and unset, clearing a title with an empty string | complete the partial: `agha sessions update <id> [--no-title] [--timeline id] [--label k=v...] [--unset-label k...]`; aliases `rename`, `close`, `reopen`, `use-timeline` | P1 | S | P/Sessions.ts:111-129; A/features/sessions/Actions.ts:17; C/commands/Commands.ts:30-47; plugin-commands Sessions.ts; C/commands/Sessions.ts:243-268 |
| sessions.settings.get | none | missing | own layer, effective values and origin | `agha sessions settings show <id> [--effective] [--key k]` | P1 | S | P/Sessions.ts:130-142; A/features/sessions/SessionSettingsBody.tsx:52 |
| sessions.settings.update | `commands run <sid> /model <addr>`, `/reasoning <level>`, `/limits steps <n\|off>`, `/approvals <mode>` (call updateSessionSettings) | partial | arbitrary key set/unset, `--replace`, `--expected-version`, `--file` | complete the partial: `agha sessions settings set <id> [--set k=v...] [--unset k...] [--replace] [--expected-version n] [--file f\|-]` | P1 | M | P/Sessions.ts:143-164; A/features/chat/PermissionSelector.tsx:46; plugin-commands Models.ts:31-68 |
| sessions.regenerate | `commands run <sid> /regenerate` and `/retry` (head turn only) | partial | a chosen turn, `--timeline`, `--instructions`, following the new turn | complete the partial: `agha sessions regenerate <sid> <turn> [--timeline id] [--instructions t] [--no-follow]` | P1 | M | P/Sessions.ts:248-260; A/screens/chat/ChatScreen.tsx:145-148; plugin-commands Sessions.ts:87-102 |
| sessions.edit_and_regenerate | none | missing | replace user message and rerun | `agha sessions edit <sid> <turn> <msg\|-> [--timeline id] [--no-follow]`; chat `/edit` | P1 | M | P/Sessions.ts:261-273; A/ChatScreen.tsx:148 |
| sessions.timelines | none | missing | timeline ids and active one (flags elsewhere need them) | `agha sessions timelines <id>` | P1 | S | P/Sessions.ts:287-299; C/commands/Sessions.ts:115,139,253 |
| sessions.usage | none | missing | turns, tokens, cost over all branches | `agha sessions usage <id>`; chat `/usage` | P1 | S | P/Sessions.ts:432-444; A/features/cost/SessionUsage.tsx |
| sessions.transcript | `sessions show --transcript` | partial | paging, timeline, full text (cut to 160), tool calls | `agha sessions transcript <id> [--timeline id] [--limit n] [--cursor c] [--all] [--full] [--tools]` | P1 | M | P/Sessions.ts:300-317; C/commands/Sessions.ts:57-83 |
| sessions.create | implicit in run/chat/attach (--type --agent --title) | partial | labels, trigger, source, team_ref, idempotency key, `agent` binding; no standalone create | `agha sessions new [--title] [--type] [--bind-agent slug] [--label k=v...] [--idempotency-key k]` | P2 | S | P/Sessions.ts:50-71; C/commands/Sessions.ts:7-17 |
| sessions.list | `sessions ls [--state --type --limit --cursor]` | partial | filters agent_ref, trigger, source, parent, owner, created_from/to, labels; `--all` | `sessions ls [--agent] [--trigger] [--source] [--parent] [--owner] [--since] [--until] [--label k=v...] [--all]` | P2 | S | P/Sessions.ts:86-110; C/commands/Sessions.ts:19-48 |
| sessions.agent.get | none | missing | binding view | `sessions agent show <id>` | P2 | S | P/Sessions.ts:165-177; A/features/chat/AgentChip.tsx:37 |
| sessions.agent.bind | none | missing | bind existing session | `sessions agent bind <id> <agent>` | P2 | S | P/Sessions.ts:178-190; A/AgentChip.tsx:52 |
| sessions.agent.unbind | none | missing | unbind | `sessions agent unbind <id>` | P2 | S | P/Sessions.ts:191-203; A/AgentChip.tsx:50 |
| sessions.agent.history | none | missing | past bindings | `sessions agent history <id>` | P3 | S | P/Sessions.ts:204-216; A/features/sessions/SessionAgent.tsx:13 |
| sessions.children | none | missing | sub-agent sessions and work state | `sessions children <id> [--turn id]` | P2 | S | P/Sessions.ts:274-286; A/features/subagents/useSubAgents.ts |
| sessions.summaries.list | none | missing | compaction summaries | `sessions summaries <id> [--timeline id]` | P2 | S | P/Sessions.ts:318-330; A/features/tree/SessionPanel.tsx |
| sessions.context.measure | none | missing | context window use | `sessions context <id> [--timeline id]`; chat `/context` | P2 | S | P/Sessions.ts:331-343; A/features/chat/ContextMeter.tsx |
| sessions.workspace.get | `commands run <sid> /pwd` (`files ls/read` cover content) | partial | a first-class command or a line in `sessions show` | `sessions workspace <id>` or a line in `sessions show` | P3 | S | P/Sessions.ts:344-356; A/features/chat/Composer.tsx:235; plugin-commands Files.ts:11 |
| sessions.get | `sessions show <id>` | covered | human view omits labels, trigger, source, owner, timeline (json has them) | none | none | none | P/Sessions.ts:73; C/commands/Sessions.ts:50-85 |
| sessions.delete | `sessions rm <id> [--yes]` | covered | single id only | none (optional several ids) | none | none | P/Sessions.ts:217-229; C/commands/Sessions.ts:87-106 |
| sessions.branch_from_message | `sessions branch <id> <msg> [--title --timeline]` | covered | message id must come from transcript; no hint to continue | none | none | none | P/Sessions.ts:230-247; C/commands/Sessions.ts:108-127 |
| sessions.export | `sessions export <id> [--format --name --timeline]` | covered | writes only server-side into working folder; no `--stdout` | none (optional `--stdout`) | none | none | P/Sessions.ts:357-374; C/commands/Sessions.ts:129-156 |
| sessions.operations.list | `sessions operations list <id> [...]` | covered | all filters present | none | none | none | P/Sessions.ts:375-395; C/commands/Sessions.ts:161-209 |
| sessions.operations.get | `sessions operations get <id> <run>` | covered | none | none | none | none | P/Sessions.ts:396-408; C/commands/Sessions.ts:211-241 |
| sessions.operations.run | `sessions operations run <id> <op> [--title --guidance --timeline]` | covered | human view omits typed result (json has it) | none (optional print result) | none | none | P/Sessions.ts:409-431; C/commands/Sessions.ts:243-268 |

### 3.2 Turns (Turns.ts)

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| turns.start | `run [prompt\|-] --session`, `chat --session` | partial | sends only {sessionId, message, expandCommands}; no timeline, per-turn model/settings, instructions, metadata, idempotency key, external_ref, expiry, `--detach`; queued result gives no request id | `run [prompt\|-] --session id [--timeline id] [--model m\|--set k=v] [--instructions t] [--idempotency-key k] [--metadata k=v] [--detach] [--on-approval ask\|yes\|no\|wait] [--timeout s]` | P1 | M | P/Turns.ts:69-81; C/Turn.ts:56-104; C/commands/Run.ts:10-40 |
| turns.follow | implicit in run/chat for own turn | partial | cannot attach to running turn, `--after`, replay, `--no-deltas`; (`attach` is file upload) | `agha turns follow <sid> <turn> [--after seq] [--no-deltas]`; alias `follow <sid>` (latest unfinished) | P1 | M | P/Turns.ts:244-261; C/Turn.ts:83-96; C/commands/Files.ts:61 |
| turns.cancel | Ctrl-C in run/chat; `commands run <sid> /stop` (from another shell) | partial | `--reason`, `--clear-queue`, a chosen turn | complete the partial: `agha turns cancel <sid> [turn] [--reason t] [--clear-queue]`; chat `/stop` | P1 | S | P/Turns.ts:221-243; C/Turn.ts:90-95; plugin-commands Turns.ts:23-26 |
| turns.get | internal fallback only | partial | no `turns show` | `agha turns show <sid> <turn> [--tools] [--wait]` (exit 9 unless final_answer) | P1 | S | P/Turns.ts:182-194; C/Turn.ts:100-102 |
| turns.list | none | missing | light turn list with ids and state | `agha turns ls <sid> [--timeline id]` | P1 | S | P/Turns.ts:208-220; A/ChatScreen.tsx |
| turns.queue.list | none | missing | see queue behind a running turn | `agha queue ls <sid> [--all] [--limit n]` | P1 | S | P/Turns.ts:100-116; A/features/chat/useQueue.ts |
| turns.queue.withdraw | none | missing | take back queued message | `agha queue rm <sid> <request-id>` | P1 | S | P/Turns.ts:117-129 |
| turns.steer | `commands run <sid> /steer <text>` (mode inject only) | partial | `--mode redirect`, `--reason`, `--when-idle`, structured output; chat loop blocks on each turn. The protocol method is called by neither CLI nor app directly; the app's Steer button is `queue.steer` | complete the partial: `agha turns steer <sid> <msg\|-> [--mode inject\|redirect] [--reason t] [--when-idle next_turn\|refuse]`; chat `/steer` | P2 | M | P/Turns.ts:82-99; C/commands/Run.ts:55-69; plugin-commands Turns.ts:27-34 |
| turns.queue.promote | none | missing | queued to steer | `agha queue promote <sid> <request-id>` | P2 | S | P/Turns.ts:130-142 |
| turns.calls | none | missing | model calls, tokens, cost per turn | `agha turns calls <sid> <turn>` | P2 | S | P/Turns.ts:195-207; A/features/chat/MessageActions.tsx |
| turns.answer | `approvals answer ... --turn`, in-run prompts | partial | question asks (replies) only interactive | `approvals answer ... [--choose id,id] [--text t]` | P2 | S | P/Turns.ts:262-282; C/commands/Approvals.ts:27-62 |
| turns.feedback.rate | none | missing | thumbs up/down + comment (surface=cli) | `agha feedback rate <sid> <turn> up\|down [--message id] [--comment t]` | P2 | S | P/Turns.ts:296-313 |
| turns.queue.edit.begin | none | missing | edit lease | folded into `agha queue edit <sid> <req> [msg\|-]` | P3 | M | P/Turns.ts:143-155; A/useQueue.ts:146 |
| turns.queue.edit.commit | none | missing | commit | same command | P3 | S | P/Turns.ts:156-168 |
| turns.queue.edit.cancel | none | missing | release lease | `queue edit --release <sid> <req> <lease>` (rare) | P3 | S | P/Turns.ts:169-181 |
| turns.feedback.get | none | missing | own rating, tally | `agha feedback show <sid> <turn> [--message id]` | P3 | S | P/Turns.ts:283-295 |
| turns.feedback.edit | none | missing | edit rating (app: demo only) | `feedback rate` upsert, `--comment ''` clears | P3 | S | P/Turns.ts:314-330; A/demo/Backend.ts:786 |
| turns.feedback.remove | none | missing | remove rating | `agha feedback rm <sid> <turn> [--message id]` | P3 | S | P/Turns.ts:332-343 |

### 3.3 Subscriptions (Subscriptions.ts; turns.follow is in 3.2)

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| sessions.watch | none | missing | live changes of one or all sessions; resumable with `after` | `agha sessions watch [id] [--after c] [--json]` | P1 | S | P/Subscriptions.ts:61-77; API Watches.ts:44-81 |
| approvals.watch | none (app polls) | missing | stream or wait for asks; confirm server push works end to end first | `agha approvals watch [sid]`; `agha approvals wait [sid] [--timeout s] [--count n]` | P1 | S | P/Subscriptions.ts:78-94; A/features/approvals/Approvals.ts:44-52 |
| jobs.watch | none | missing | stream jobs of a session | `agha jobs watch <sid>`; `jobs wait <sid> [--timeout s]` | P2 | S | P/Subscriptions.ts:95-107; API Watches.ts:111-120 |
| memory.watch | none | missing | memory change stream; no `after`, so reconnect loses events | `agha memory watch [--session id]` | P3 | S | P/Subscriptions.ts:108-120; SDK/Socket.ts:345 |
| host.events | none | missing | operator loop ticks, scope admin.operator | `agha admin events [--json]` | P3 | S | P/Subscriptions.ts:52-58,121-133 |

### 3.4 Approvals, files, traces, jobs, workspace folders

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| traces.turn.read | none | missing | ndjson trace lines (app "Save trace") | `agha trace read <sid> <turn> [--attempt n] [--no-deltas] [--out f]` | P1 | S | P/Traces.ts:41-57; A/features/chat/MessageActions.tsx:81 |
| traces.turn.get | none | missing | spans of a turn | `agha trace show <sid> <turn>` | P2 | S | P/Traces.ts:14-39; A/screens/traces/TraceScreen.tsx:86 |
| traces.session.build | none (`explain` is config) | missing | session trace tree and problems | `agha trace session <sid>` (exit non-zero if problems) | P2 | M | P/Traces.ts:58-75; C/commands/Info.ts:72-83 |
| jobs.list | none | missing | background tool calls | `agha jobs ls <sid> [--state s...] [--limit n]` | P2 | S | P/Jobs.ts:11-27 |
| jobs.get | none | missing | one job | `agha jobs show <job-id>` | P2 | S | P/Jobs.ts:28-40 |
| jobs.cancel | none | missing | cancel job | `agha jobs cancel <job-id>` | P2 | S | P/Jobs.ts:41-53 |
| workspace.folders.list | none | missing | extra folders and access | `agha folders ls` | P2 | S | P/Workspace.ts:18-29; A/features/settings/FoldersTab.tsx:169 |
| workspace.folders.add | none | missing | add or change access (full is operator-only) | `agha folders add <abs-path> [--access ask\|full]` | P2 | S | P/Workspace.ts:30-45 |
| workspace.folders.remove | none | missing | remove | `agha folders rm <path>` | P2 | S | P/Workspace.ts:46-58 |
| approvals.waiting | `approvals ls` | partial | no limit or paging; table lacks deadline and state | `approvals ls [--limit n] [--all]` | P2 | S | P/Approvals.ts:62-66; C/commands/Approvals.ts:17 |
| approvals.answer | `approvals answer <sid> <ask> --approve\|--deny` | partial | `replies` for question asks | `--reply text` (repeatable) | P2 | S | P/Approvals.ts:45-53; C/commands/Approvals.ts:43-61 |
| files.units.read | `files read <id> --units [--from --to]` | partial | cursor, limit, max_chars; ignores next_cursor and truncated | `--limit n --max-chars n --cursor c --all`; print truncated note | P2 | S | P/Files.ts:92-114; C/commands/Files.ts:116-121 |
| approvals.list | `approvals ls <sid>` | covered | no paging flags | none | none | none | P/Approvals.ts:28; C/commands/Approvals.ts:21 |
| files.attach | `attach <file> [--session --name --type --wait]` | covered | no media-type override; fixed 60 s wait | optional `--media-type`, `--timeout` | P3 | S | P/Files.ts:27; C/commands/Files.ts:26-82 |
| files.list | `files ls <sid>` | covered | none | none | none | none | P/Files.ts:40; C/commands/Files.ts:84-98 |
| files.get | `files show <id>` | covered | none | none | none | none | P/Files.ts:53; C/commands/Files.ts:153-179 |
| files.read | `files read <id> [--out --range]` | covered | binary to stdout corrupted by text decode | optional refuse/warn | P3 | S | P/Files.ts:66; C/commands/Files.ts:100-137 |
| files.delete | `files rm <id>` | covered | no `--yes` confirm | none | none | none | P/Files.ts:79; C/commands/Files.ts:139-151 |

### 3.5 Memory, search, history

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| memory.search | `search --memory <q> [--mode --limit]` | partial | kinds, tags/mode, keywords, since, include-superseded, min-relevance, scope filters; output omits session/tags/origin/notice | `search --memory <q> [--kind k...] [--tag t...] [--tags-mode] [--keyword w...] [--keywords-mode] [--since iso] [--include-superseded] [--min-relevance n\|auto] [--session id...] [--agent r...] [--team r...] [--session-type t...]` | P1 | M | P/Search.ts:129-170; C/commands/Memory.ts:22-58 |
| history.search | `search <q> [--mode --limit]` | partial | source, edge, session-type, label, since/until, timeline, exclude-session; truncated, bound not shown | `search <q> [--source s...] [--edge first\|last] [--session-type t...] [--label k=v...] [--since] [--until] [--timeline t] [--exclude-session id...]` | P1 | M | P/Search.ts:61-95; A/screens/search/SearchScreen.tsx:60 |
| history.read | none | missing | read turns like a model; follow-up of a search hit | `agha sessions read <sid> [--turns 3-7\|--turn-id id...] [--scope s...] [--file id --units a-b] [--timeline t] [--limit n] [--max-chars n] [--cursor c]`; accept hit path | P1 | M | P/Search.ts:96-128 |
| memory.labels.list | none | missing | label registry, counts | `memory labels ls` | P1 | S | P/Memory.ts:157-169; A/features/memory/LabelsManager.tsx:36 |
| memory.labels.create | none | missing | create | `memory labels add <name> [--purpose tag\|category] [--description t]` | P2 | S | P/Memory.ts:170-186 |
| memory.labels.update | none | missing | edit | `memory labels edit <id> [--name] [--purpose] [--description]` | P2 | S | P/Memory.ts:187-201 |
| memory.labels.delete | none | missing | delete with reassign or strip | `memory labels rm <id> [--reassign-to l] [--strip]` | P2 | S | P/Memory.ts:202-218 |
| memory.facts.members | none | missing | dry run for `rm --everywhere` | `memory members <id>` or `memory rm --dry-run` | P2 | S | P/Memory.ts:115-127 |
| memory.facts.import | none | missing | bulk 1-500, idempotent on external_key | `memory import <sid> <file\|-> [--timeline id]` (chunks of 500) | P2 | M | P/Memory.ts:128-156 |
| memory.admin.tag | none | missing | bulk tag sessions | `memory tag <sid...> --tag t...` or `--from f.json` | P3 | S | P/Memory.ts:288-302 |
| memory.facts.list | `memory ls <sid> --superseded --tag` | partial | tags-mode, limit, cursor, next cursor not shown | `--tags-mode all --limit n --cursor c --all` | P2 | S | P/Memory.ts:30-46; C/commands/Memory.ts:60-73 |
| memory.facts.edit | `memory edit <id> --statement --kind --tag` | partial | cannot clear tags (empty means keep) | `--clear-tags` | P2 | S | P/Memory.ts:60-79; C/commands/Memory.ts:133 |
| memory.facts.add | `memory add <sid> <stmt...> --kind` | partial | `--timeline` | `--timeline id` | P3 | S | P/Memory.ts:17-28; C/commands/Memory.ts:100-112 |
| memory.admin.tombstones.list | `memory tombstones ls --agent --limit` | partial | visibility, team, cursor; JSON in human mode | add flags, table | P3 | S | P/Memory.ts:219-237; C/commands/Memory.ts:215-229 |
| memory.admin.embeddings.status | `memory embeddings` | partial | `--max-attempts`, by_model rows | add | P3 | S | P/Memory.ts:251-268; C/commands/Memory.ts:196-213 |
| memory.admin.export | `memory export [--session --agent --with-history --limit --cursor]` | covered | one page only, always JSON | `--all` JSONL (pairs with import) | P2 | S | P/Memory.ts:269-287; C/commands/Memory.ts:166-194 |
| memory.facts.get | `memory get <id>` | covered | none | none | none | none | P/Memory.ts:47-59; C/commands/Memory.ts:75-98 |
| memory.facts.remove | `memory rm <sid> <id> --history --everywhere` | covered | no dry run, no confirm, removed_ids not shown | see members | none | none | P/Memory.ts:80-97; C/commands/Memory.ts:138-150 |
| memory.facts.history | `memory history <id>` | covered | cluster only in json | none | none | none | P/Memory.ts:98-114; C/commands/Memory.ts:152-164 |
| memory.admin.tombstones.lift | `memory tombstones lift <id>` | covered | none | none | none | none | P/Memory.ts:238-250; C/commands/Memory.ts:231-243 |

### 3.6 Extensibility (all unmapped methods need config:admin for writes)

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| agents.list | none | missing | catalogue ids (needed by `--agent`) | `agents ls [--origin o] [--missing]` | P1 | S | P/Agents.ts:66; A/features/chat/AgentChip.tsx:34 |
| agents.get | none | missing | definition, YAML, requires | `agents show <id> [--yaml]` | P1 | S | P/Agents.ts:79 |
| skills.list | none | missing | mounted skills | `skills ls` | P1 | S | P/Commands.ts:224 |
| skills.get | none | missing | one skill in full | `skills show <name>` | P1 | S | P/Commands.ts:237 |
| tools.list | none | missing | mounted/enabled tools | `tools ls [sid]` | P1 | S | P/Commands.ts:284 |
| tools.get | none | missing | description, schemas | `tools show <name>` | P1 | S | P/Commands.ts:271 |
| tool_groups.list | `session_id` | covered | derived and custom tool groups | `tool-groups ls [--session sid]` | P2 | S | P/ToolGroups.ts; C/commands/ToolGroups.ts |
| tool_groups.put | `group_id`, `name`, `description`, `members` | covered | create or replace a custom group | `tool-groups put <name> [--member m]...` | P2 | S | P/ToolGroups.ts; C/commands/ToolGroups.ts |
| tool_groups.delete | `group_id` | covered | remove a custom group | `tool-groups rm <group-id>` | P2 | S | P/ToolGroups.ts; C/commands/ToolGroups.ts |
| mcp.servers.list | none | missing | servers and tools | `mcp ls` | P1 | S | P/Mcp.ts:38 |
| marketplace.list | none | missing | marketplaces, plugins, skill repos | `marketplace ls` | P1 | S | P/Marketplace.ts:83 |
| agents.save | none | missing | save from YAML | `agents save <file\|-> [--id i] [--scope user\|project]` | P2 | S | P/Agents.ts:92 |
| agents.delete | none | missing | remove | `agents rm <id> [--yes]` | P2 | S | P/Agents.ts:109 |
| agents.import | none | missing | validate / dry run, CI lint | `agents import <file\|-> [--save] [--scope s]` | P2 | S | P/Agents.ts:122 |
| agents.export | none | missing | YAML out | `agents export <id> [--include-skills] [--out f]` | P2 | S | P/Agents.ts:145 |
| commands.get | none | missing | template and file text | `commands show <id> [--text]` | P2 | S | P/Commands.ts:126 |
| commands.save | none | missing | write user prompt command | `commands save <file\|-> [--id i]` | P2 | S | P/Commands.ts:139 |
| commands.delete | none | missing | remove | `commands rm <id> [--yes]` | P2 | S | P/Commands.ts:155 |
| skills.export | none | missing | zip (base64) or inline | `skills export <name> [--format zip\|inline] [--out f]` | P2 | M | P/Commands.ts:250-265 |
| plugins.list | none | missing | plugins mounted | `plugins ls` | P2 | S | P/Commands.ts:297 |
| mcp.servers.connect | none | missing | connect by id or url, headers (secret refs only) | `mcp connect <id> [--url u] [--header n=v...] [--trust-annotations]` | P2 | M | P/Mcp.ts:51-66 |
| mcp.servers.disconnect | none | missing | disconnect | `mcp disconnect <id>` | P2 | S | P/Mcp.ts:69 |
| mcp.servers.remove | none | missing | forget | `mcp rm <id>` | P2 | S | P/Mcp.ts:95 |
| marketplace.inspect | none | missing | preview before install | `marketplace inspect plugin\|skills <ref>` | P2 | S | P/Marketplace.ts:96 |
| marketplace.add | none | missing | add marketplace, plugin, skills (trust) | `marketplace add marketplace\|plugin\|skills <ref> [--scope s] [--trust]` | P2 | M | P/Marketplace.ts:109 |
| commands.import | none | missing | validate/write | `commands import <file\|-> [--save]` | P3 | S | P/Commands.ts:168 |
| commands.export | none | missing | file text out | `commands export <id> [--out f]` | P3 | S | P/Commands.ts:193 |
| prompts.list | none | missing | op_* prompts and overrides | `prompts ls` | P3 | S | P/Prompts.ts:44 |
| prompts.get | none | missing | builtin/current/file text | `prompts show <id> [--builtin\|--current]` | P3 | S | P/Prompts.ts:57 |
| prompts.set | none | missing | replace prompt | `prompts set <id> <file\|->` | P3 | S | P/Prompts.ts:70 |
| prompts.reset | none | missing | remove override | `prompts reset <id> [--yes]` | P3 | S | P/Prompts.ts:83 |
| ui.contributions.list | none | missing | UI slot manifest (debug only) | `ui contributions` (optional) | P3 | S | P/Commands.ts:310 |
| mcp.servers.set_loading | none | missing | always or on_demand | `mcp loading <id> always\|on_demand` | P3 | S | P/Mcp.ts:82 |
| marketplace.update | none | missing | refetch | `marketplace update <kind> <ref> [--scope] [--trust]` | P3 | S | P/Marketplace.ts:122 |
| marketplace.remove | none | missing | remove | `marketplace rm <kind> <ref> [--scope]` | P3 | S | P/Marketplace.ts:135 |
| marketplace.set_enabled | none | missing | enable/disable | `marketplace enable\|disable <plugin@mkt> [--scope]` | P3 | S | P/Marketplace.ts:148 |
| marketplace.upload | none | missing | raw zip upload; check SDK exposes raw body | `marketplace upload <zip>` | P3 | M | P/Marketplace.ts:161-168 |
| commands.list | `commands ls [sid]` | covered | no paging flags | none | none | none | P/Commands.ts:113; C/commands/Commands.ts:6-26 |
| commands.run | `commands run <sid> </name> [args] [--confirm]` | covered | none; runs the server-side slash actions (see section 1); client-only actions only answer "done by the app" | none | none | none | P/Commands.ts:206; C/commands/Commands.ts:28-60 |

### 3.7 Config, session types, models, usage, catalogue, admin, meta

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| usage.report | none | missing | spend by owner/agent/type/trigger/source/label/aspect/operation, filters, range (scope usage:read) | `agha usage [--by dim] [--label-key k] [--owner] [--agent] [--type] [--trigger] [--source] [--label k=v...] [--from] [--to]` | P1 | M | P/Models.ts:162-171,201-219; A/screens/models/ModelsScreen.tsx:129 |
| session_types.list | none | missing | valid types | `session-types ls [--active]` | P1 | S | P/Config.ts:75-86; A/SettingsScreen.tsx:262 |
| session_types.get | none | missing | one type | `session-types show <code>` | P2 | S | P/Config.ts:88-99 |
| session_types.settings.get | none | missing | stored layer 3 | `session-types settings show <code> [--version n]` | P2 | S | P/Config.ts:101-112 |
| session_types.settings.update | none | missing | write version (needs config:admin) | `session-types settings set <code> [--config json\|@f] [--graph g] [--harness h] [--replace] [--expected-version n]` | P2 | M | P/Config.ts:127-147; A/TypeSettingsEditor.tsx:35 |
| usage.active | none | missing | counts of open turns | `usage active [filters]` | P2 | S | P/Models.ts:221-232 |
| model_catalogue.read | none | missing | labs/models/providers/links | `models catalogue show [--kind k] [--id i]` | P2 | M | P/ModelCatalogue.ts:248-263 |
| model_catalogue.apply | none | missing | edit user layer | `models catalogue apply --file ops.json`; shorthand `hide\|reset\|set` | P2 | M | P/ModelCatalogue.ts:264-276 |
| model_catalogue.test | none | missing | connectivity check, exit code | `models catalogue test (--provider id\|--link id)` | P2 | S | P/ModelCatalogue.ts:277-289 |
| meta.health | none | missing | liveness probe without token | `agha health` | P2 | S | P/Meta.ts:360-372; A/sidecar/Manager.ts:161 |
| meta.info | none | missing | protocol range, server version, features | `agha info` / `agha version --server` | P2 | S | P/Meta.ts:373-391 |
| config.explain | `explain <key> [--type]` | partial | session and call layers | `--session id --call json\|@f` | P2 | S | P/Config.ts:35-40; C/commands/Info.ts:72-95 |
| admin.files.collect | none | missing | blob GC (admin:operator) | `admin files collect [--limit n]` | P3 | S | P/Admin.ts:323-335 |
| admin.drain | none | missing | run extraction/embedding now | `admin drain` | P3 | S | P/Admin.ts:336-348 |
| session_types.settings.versions | none | missing | version history | `session-types settings versions <code>` | P3 | S | P/Config.ts:114-125 |
| models.get | `models <address>` | partial | human view omits capabilities, context | add rows | P3 | S | P/Models.ts:188-199; C/commands/Info.ts:18-32 |
| config.describe | `config` | covered | none | none | none | none | P/Config.ts:18; C/commands/Info.ts:97-120 |
| config.doctor | `doctor` | covered | prompts section only in json | none | none | none | P/Config.ts:49-60; C/commands/Info.ts:41-70 |
| config.keys | `config keys` | covered | none | none | none | none | P/Config.ts:61-73 |
| models.list | `models [--provider]` | covered | no paging flags | none | none | none | P/Models.ts:175-186 |
| operations.catalogue | `operations catalogue` | covered | schemas only in json | none | none | none | P/Operations.ts:418-430 |
| meta.whoami | `whoami` | covered | no scopes row | optional scopes | P3 | S | P/Meta.ts:392-404; C/commands/Info.ts:136-157 |
| REST POST /api/v1/harness/shutdown (route) | none; `serve` runs foreground | missing | stop a remote or sidecar server (admin:operator) | `admin shutdown` | P3 | S | packages/protocol/src/wire/Prefixes.ts:11; apps/agent-harness-api/src/Server.ts:80-105 |
| serve (feature) | `serve` | covered | flags not in completion | none | none | none | C/commands/Serve.ts:11-16 |
| profile ls/show/set/use/rm (feature) | `profile ...` | covered | no `--token-stdin` | none | none | none | C/commands/Profiles.ts:11-115 |

### 3.8 AI family (`/api/v1/ai`, routes)

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| generic request (feature, not a route) | none | missing | POST any body to any kind | `ai call <kind> [--request f\|-] [--stream] [--out f]` | P2 | M | SDK/Ai.ts:98-158 |
| embeddings | none | missing | vectors | `ai embed <text...>\|--file f\|- --model id [--dimensions n]` | P2 | S | SDK/Ai.ts:113-116 |
| embeddings/models | none (only `--modality`) | missing | per-kind list | `ai models --kind embedding` | P2 | S | SDK/Ai.ts:115; AiPaths.ts:24 |
| images sync | none | missing | decode and save | `ai image <prompt...> --model id [--out path] [--n n] [--size WxH]` | P2 | M | SDK/Ai.ts:124-126 |
| videos create | none | missing | async job | `ai video <prompt...> --model id [--wait] [--out f]` | P2 | M | SDK/Ai.ts:134-135 |
| videos get/wait | none | missing | poll with progress (stderr lines, timeout) | `ai video get <id> [--wait] [--interval s] [--timeout s]` | P2 | S | SDK/Ai.ts:136-137,324-337 |
| videos content | none | missing | bytes to file, refuse TTY | `ai video content <id> --out f` | P2 | S | SDK/Ai.ts:138 |
| audio/speech | none | missing | bytes out | `ai speech <text...> --model id [--voice v] [--format f] --out f` | P2 | S | SDK/Ai.ts:141-144 |
| audio/transcriptions | none | missing | file input; SDK sends JSON only, check server route first | `ai transcribe <audio> --model id [--language l]` | P2 | M | SDK/Ai.ts:145-148,263-266 |
| responses | none | missing | create and stream | `ai responses <input...> [--stream=false]` | P3 | S | SDK/Ai.ts:105-108 |
| messages | none | missing | create and stream | `ai messages <text...> [--max-tokens n]` | P3 | S | SDK/Ai.ts:109-112 |
| rerank | none | missing | query + docs | `ai rerank <q> --documents f\|- --model id [--top-n n]` | P3 | S | SDK/Ai.ts:117-120 |
| rerank/models | none | missing | per-kind list | `ai models --kind rerank` | P3 | S | SDK/Ai.ts:119 |
| decisions | none | missing | JSON body | `ai decide --request f\|-` | P3 | S | SDK/Ai.ts:121 |
| systemone (alias) | none | missing | alias of decisions | `ai decide --dialect systemone` | P3 | S | SDK/Ai.ts:122 |
| extractions | none | missing | JSON body | `ai extract --request f\|- [--schema f]` | P3 | S | SDK/Ai.ts:123 |
| images/jobs create | none | missing | async | `ai image jobs create ... [--wait] [--out d]` | P3 | M | SDK/Ai.ts:127-128 |
| images/jobs get/wait | none | missing | poll | `ai image jobs get <id> [--wait]` | P3 | S | SDK/Ai.ts:129-131 |
| models endpoints | none | missing | endpoints of a model | `ai models endpoints <author/slug>` | P3 | S | SDK/Ai.ts:151 |
| generation content | none | missing | content of a record | `ai generation <id> --content` | P3 | S | SDK/Ai.ts:156 |
| images/models, videos/models, speech/models, transcriptions/models (one row merging 4 routes) | only `ai models --modality` | partial | per-kind routes | `ai models --kind image\|video\|speech\|transcription` | P3 | S | SDK/Ai.ts:126,139,143,147 |
| chat/completions (one route; stream is the default mode, non-stream is a mode of it) | `ai chat` | covered | `--json` disables streaming, no JSON-lines; Ctrl-C signal not passed to ai calls (Ai.ts; first Ctrl-C ignored); no reconnect; non-stream gaps: multi-turn, temperature, max tokens, tools, response_format, file/stdin | pass `signal`; `--json --stream` one line per chunk; `ai chat [--request f\|-] [--messages-file f] [--temperature n] [--max-tokens n] [--session id]` | P2 | S | SDK/Ai.ts:102,315-318; C/commands/Ai.ts:71-98; C/bin.ts:9-15 |
| models list | `ai models [--modality]` | covered | price and modalities only in json | optional columns | P3 | S | SDK/Ai.ts:366-371; C/commands/Ai.ts:11-30 |
| generation get | `ai generation <id>` | covered | none | none | none | none | SDK/Ai.ts:155; C/commands/Ai.ts:101-115 |
| capabilities | `ai capabilities` | covered | scope, stream, async, backends only in json | optional `--reserved` | P3 | S | SDK/Ai.ts:73-84; C/commands/Ai.ts:32-47 |
| reserved kinds (18, answer 501; not a route) | via `ai capabilities` | n/a | no command per kind | none | none | none | Kinds.ts:116-133; docs/AI_API.md:57-59 |
| cross: file input (stdin or --file) on ai | none | missing | argv only | `--file f\|-` on ai commands | P2 | S | C/commands/Ai.ts:53,67 |
| cross: binary output --out | none | missing | AiBytes never written | `--out`, refuse TTY | P2 | S | SDK/Ai.ts:62,138,142; C/commands/Files.ts:128 |
| cross: job polling with progress | none | missing | `--wait --interval --timeout`, progress lines per AGENTS.md | as listed | P2 | S | SDK/Ai.ts:324-337 |
| cross: link call to session | none | partial | `--session id`; generation id only on stderr | `--session id` | P3 | S | docs/AI_API.md:69-71 |
| cross: --local | refuses (needsServer) | covered | intended | none | none | none | C/commands/Ai.ts:17-18 |
| cross: error mapping | generic | covered | none | none | none | none | SDK/Ai.ts:163-173 |

### 3.9 Features, chat/run and streaming (not methods)

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| run: detach and wait flow | always follows | missing | print ids and return; wait with timeout and exit code | `run --detach`; `turns wait <sid> [turn] [--timeout s]` (0 final_answer, 9 other, 124 timeout) | P1 | S | C/commands/Run.ts:18-39; C/Turn.ts:60-104 |
| run: headless approvals | no stdin means silent deny (confirmed, `C/Turn.ts:28-30`) | partial | policy for unanswered asks | `--on-approval ask\|yes\|no\|wait`, `--timeout`, `--output text\|jsonl\|final` | P1 | M | C/Turn.ts:21-33,127-139 |
| chat REPL slash commands | `/exit /quit /session` | partial | the REPL does not route other `/name` lines. Server-side actions already run through `client.commands.run`, which the CLI already uses (`/stop`, `/retry`, `/regenerate`, `/steer`, `/model`, `/reasoning`, `/rename`, etc.). Only the client-only actions (`/edit`, `/usage`, `/context`, `/cost`, `/queue`, `/agent`, `/settings`, `/skills`, `/tools`, `/plugins`, `/labels`, `/trace`, `/delegates`) lack a CLI form. Also no `--continue`, `--timeline`; input blocked while a turn runs | route any `/name` line of the REPL to `commands.run` (names are `/stop` and `/retry`, not `/cancel`); client-only actions map to the commands above; `chat --continue --timeline` | P2 | S | C/commands/Run.ts:43-72; C/commands/Commands.ts:40,50-51 |
| id discovery | copy from `--json` | partial | `@last` for session and turn id; ids in tables | accept `@last` | P2 | M | C/Command.ts:47; C/commands/Sessions.ts:110 |
| sessions tail | none | missing | follow a whole session (sessions.watch + turns.follow); may need protocol support | `sessions tail <sid> [--json] [--from-start]` | P2 | M | P/Subscriptions.ts:61-77 |
| model and reasoning selection on run/chat | `commands run <sid> /model <addr>` and `/reasoning <level>` set them on an existing session; `models` read only | partial | `run` and `chat` cannot set them WHILE CREATING the session (flags `--model`, `--reasoning`): slash actions typed inside run/chat are refused with `command_not_expandable` (docs/COMMANDS.md:191-195) | `run --model addr --reasoning lvl` (via turn settings or session label) | P1 | S | A/features/chat/ModelSelector.tsx:74; plugin-commands Models.ts:31-68; docs/COMMANDS.md:191-195 |
| `--agent` semantics | sends legacy agentRef (confirmed, `C/commands/Sessions.ts:9-14`) | partial | behaviour gap: not the catalogue binding | send `agent` in sessions.create; keep `--agent-ref` for legacy | P1 | S | C/commands/Sessions.ts:11-14; P/Sessions.ts:63 |
| session settings via `--set` on run/chat/new | none | missing | per-session overrides at creation | `--set k=v` | P2 | S | A/screens/sessions/useCreateSession.ts |

### 3.10 Cross-cutting (CLI quality)

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| pagination --limit/--cursor | only sessions ls, operations list, memory export, search, tombstones (limit) | partial | files ls, memory ls, approvals ls, models, commands ls, transcript, history take none; `nextCursor` dropped silently; "more:" note only on two lists | `--limit --cursor` and the `more:` stderr note on every paged list | P1 | M | C/commands/Sessions.ts:29-45,173-206; C/commands/Files.ts:85-96 |
| pagination --all | none | missing | follow nextCursor | shared `--all`; json = one merged document or ndjson | P1 | M | C/commands/Memory.ts:168 |
| JSON lines for streams | `run/chat --json` only | partial | `ctx.print` is pretty-printed; no cursor in lines; no shared watch helper | one helper: compact lines, `{cursor,event}` | P1 | S | C/Turn.ts:83-86; C/Main.ts:281; protocol ws/Feed.ts:177-187 |
| file input helper (`<file\|->`, `--out`) | only run `-`, attach path, files read `--out` | missing | no shared helper | `C/Io.ts` (or `Input.ts`) used by agents, commands, prompts, skills, catalogue, memory import | P1 | S | C/commands/Run.ts:31; C/Io.ts:7-14 |
| watch helper | none besides turns.follow | missing | one `watch(ctx, stream)` honoring `io.signal`, exit codes, reconnect note | shared helper | P1 | M | C/Turn.ts:83-99 |
| `--quiet` | none | missing | suppress `ctx.note` | global `--quiet/-q` | P2 | S | C/Command.ts:282-294 |
| non-interactive mode | decided by stdin; `Io.interactive` unused | partial | `--no-input`, timeout for unanswered asks | global `--no-input` | P2 | S | C/Io.ts:19-20,80; C/Turn.ts:127-139 |
| stdin on other commands | only `run -` | missing | `memory add -`, `attach -`, `ai chat -`, `run -f` | add `-` and `--prompt-file` | P2 | S | C/commands/Memory.ts:101-112; C/commands/Files.ts:61-80 |
| exit codes | 0-9, 130 mapped | covered | the exit table has no 408/429/503/504 (`C/Exit.ts:34`), they fall to 1; verify real Ctrl-C code (bin.ts:18 vs Exit.ts:52) | add to BY_STATUS | P2 | S | C/Exit.ts:300-372; C/bin.ts:17 |
| `--version` / version command | `--version` first arg only (handled only as argv[0], `C/Main.ts:54`) | partial | not in help or docs; no server version | `agha version [--server]` | P2 | S | C/Main.ts:54-57 |
| group help | `agha sessions` gives usage error | partial | group page; only 12 `examples:` blocks for 49 commands | `agha <group>` lists commands; examples everywhere | P2 | S | C/Help.ts:1-53 |
| docs vs table | hand-written, not checked | partial | the docs/CLI.md Commands table omits `sessions export` (confirmed); also undocumented: help, --version, -y, flags | generate Commands table from COMMANDS; add check to docs:check or a test | P2 | S | docs/CLI.md:30-47; scripts/CheckDocs.ts |
| tests gaps | table test covers most | missing | no tests for commands ls/run, files show, memory get/history/export/tombstones, config keys, chat, --version, abort | add ROWS | P2 | S | T/Commands.test.ts:31-136 |
| `--local` | most work; run/chat fail | partial | run/chat in local (no live feed) | make turns.follow work locally | P2 | L | C/Connect.ts:101-156 |
| reconnect control | SDK default (10 attempts) | partial | `--reconnect-attempts`, `--no-reconnect`, reconnect note; doc says unlimited (Rest.ts:26) vs 10 (Socket.ts:473) | global flags, stderr note | P2 | S | SDK/Socket.ts:473; SDK/Rest.ts:26 |
| Ctrl-C | first aborts, second exits 130 | partial | Ctrl-C is passed to turns.follow (`C/Turn.ts:83`) but not to ai calls (`C/commands/Ai.ts`); signal also not passed to turns.start, readLine; no detach-on-interrupt; chat exits entirely | pass `io.signal`; cancel only current turn in chat | P2 | M | C/bin.ts:6-18; C/Turn.ts:60-95 |
| admin scope errors | 403 only hint | partial | clear scope message; whoami scopes | message, doc scope per command | P2 | S | C/Command.ts:46-60 |
| naming consistency | get vs show, list vs ls | partial | no aliases (`sessions list` unknown) | alias list->ls, delete->rm, get->show in table | P3 | S | C/Table.ts:421-430 |
| `--yes` semantics | approve-all in run, no-prompt in rm | partial | `files rm` and `memory rm` do not prompt (confirmed); `tombstones lift` does not confirm; two meanings | uniform confirm for destructive; `--deny-all` | P3 | S | C/commands/Run.ts:15; C/commands/Sessions.ts:94-103 |
| output formats | `--json` only | covered | `--output table\|json\|ndjson\|yaml`; json detected by raw argv; memory export/tombstones/generation print JSON in human mode | keep; tables for the three | P3 | S | C/Main.ts:47,104 |
| token handling | flag/env/profile | covered | `--token-file`, `--token-stdin` | add | P3 | S | C/Settings.ts:43-71 |
| completion | bash, zsh, pwsh | covered | static only; no fish; no dynamic ids | fish, dynamic profile and enum values | P3 | M | C/Completion.ts:250-353 |
| update check | none | missing | none needed; private binary | optional `version --check` | P3 | M | package.json:5-6 |
| `--no-color` | none needed | n/a | plain text | none | none | none | C/Format.ts:1 |
| parsing quirks | hand-rolled parser | partial | value flag before command words; no bundled shorts | resolve command from parsed flags | P3 | S | C/Table.ts:402-430 |
| feed.gap / access_lost | ignored in human run | partial | stderr note; map access_lost to auth exit | add | P3 | S | SDK/Socket.ts:277-281; C/Turn.ts:107-152 |
| help, completion, secrets redaction, test harness, packaging, profile, serve | present (`help` and `completion` exist as commands) | covered | none | none | none | none | C/Help.ts; C/Completion.ts:99,114; C/Settings.ts:73-77; T/Support.ts |

### 3.11 App feature rows not covered above (feature level)

Rows that restate a method are merged into 3.1-3.8. Remaining unique feature rows:

| Item | Today | Status | Missing | Proposed | Pri | Eff | Evidence |
|---|---|---|---|---|---|---|---|
| New-session landing with model, reasoning, labels, folder, settings | `run/chat` with `--type --agent --title` | partial | flags as in 3.9 | see 3.9 | P1 | M | A/screens/sessions/NewSessionScreen.tsx:59-63 |
| Sessions list grouping, archived filter, label and title search | `sessions ls` | partial | `--archived`, `--query` (title search) | `sessions ls --query t` | P3 | S | A/features/sidebar/SessionList.tsx |
| Message actions (regenerate, edit, branch, rate, calls) | see 3.1, 3.2 | missing | as listed | as listed | P1 | M | A/features/chat/MessageActions.tsx |
| Settings tabs: files and embedding write path | `memory embeddings` status only | partial | via session-types settings set | covered by 3.7 | P3 | S | A/SettingsScreen.tsx |
| Plugin UI slots, command palette, theme | none | n/a | UI only | none | none | none | A/slots/Sync.tsx; A/features/palette |
| Demo mode, sidecar spawn, tray | profile and `serve` partly | n/a | app-only | none | none | none | docs/APP.md |
| Model API in app | `ai *` | covered | app has `useAi` but no call site | none | none | none | A/client/ClientProvider.tsx:38 |

## 4. Proposed command tree

New nouns and verbs, consistent with `ls/show/rm` and `sessions operations list`. Common to all: `--json`, `--limit --cursor --all` on lists, `--yes` on destructive.

Items already partly reachable through `agha commands run <sid> /name` (update, settings, regenerate, steer, cancel, workspace) are "complete the partial" work: only the missing parts are new.

```
sessions new [--title --type --bind-agent --label k=v --idempotency-key]
sessions update <id> [--no-title --timeline --label --unset-label]   (aliases rename, close, reopen, use-timeline; /rename /archive /restore /label exist via commands run)
sessions ls  + [--agent --trigger --source --parent --owner --since --until --label --all]
sessions transcript <id> [--timeline --limit --cursor --all --full --tools]
sessions read <id> [--turns a-b --turn-id --scope --file --units --timeline --limit --max-chars --cursor]
sessions timelines <id>
sessions settings show|set <id> [--effective --key | --set --unset --replace --expected-version --file]
sessions agent show|bind|unbind|history <id> [agent]
sessions children <id> [--turn]
sessions summaries <id> [--timeline]
sessions context <id> [--timeline]
sessions usage <id>
sessions workspace <id>
sessions regenerate <sid> <turn> [--timeline --instructions --no-follow]
sessions edit <sid> <turn> <msg|-> [--timeline --no-follow]
sessions watch [id] [--after]        sessions tail <id> [--from-start]
turns ls <sid> [--timeline]          turns show <sid> <turn> [--tools --wait]
turns follow <sid> <turn> [--after --no-deltas]      (alias: follow <sid>)
turns wait <sid> [turn] [--timeout]  turns cancel <sid> [turn] [--reason --clear-queue]
turns steer <sid> <msg|-> [--mode --reason --when-idle]      turns calls <sid> <turn>
queue ls <sid> [--all]  |  queue rm <sid> <req>  |  queue promote <sid> <req>  |  queue edit <sid> <req> [msg|-]
feedback rate <sid> <turn> up|down [--message --comment]  |  feedback show|rm <sid> <turn> [--message]
run / chat + [--timeline --model --reasoning --set k=v --instructions --idempotency-key --metadata --detach --on-approval --timeout --output --continue]
approvals ls + [--limit --all]  |  approvals answer + [--reply|--choose --text]  |  approvals watch [sid]  |  approvals wait [sid] [--timeout --count]
files read --units + [--limit --max-chars --cursor --all]
trace read|show <sid> <turn> [--attempt --no-deltas --out]  |  trace session <sid>
jobs ls <sid> [--state --limit]  |  jobs show <id>  |  jobs cancel <id>  |  jobs watch <sid>  |  jobs wait <sid>
folders ls | add <path> [--access] | rm <path>
memory labels ls|add|edit|rm  |  memory members <id>  |  memory import <sid> <file|->  |  memory tag  |  memory watch
memory ls/edit/add/export/tombstones + [--tags-mode --limit --cursor --all --clear-tags --timeline]
search + [--kind --tag --tags-mode --keyword --keywords-mode --since --until --include-superseded --min-relevance --session --agent --team --session-type --source --edge --label --timeline --exclude-session]
agents ls|show|save|rm|import|export
skills ls|show|export          tools ls|show          plugins ls
mcp ls|connect|disconnect|rm|loading
marketplace ls|inspect|add|update|rm|enable|disable|upload
commands show|save|rm|import|export    prompts ls|show|set|reset
session-types ls|show  |  session-types settings show|set|versions
usage [--by --label-key --owner --agent --type --trigger --source --label --from --to]  |  usage active
models catalogue show|apply|test   (fallback name: model-catalogue if `models` cannot mix address and subcommands)
admin drain | admin files collect | admin shutdown | admin events
health   |   info (or version --server)
explain + [--session --call]
ai chat/embed/image/video/speech/transcribe/responses/messages/rerank/decide/extract/call/models --kind/generation --content
global: --quiet/-q, --no-input, --reconnect-attempts, --no-reconnect
```

## 5. Cross-cutting gaps (ranked)

1. P1 Pagination: `--limit/--cursor` and `more:` note on all lists, plus `--all`.
2. P1 Shared helpers: file input `<file|->` and `--out`; compact JSON-lines watch helper with cursor; exit-code mapping for watch.
3. P1 Scripting turn flow: `run --detach`, `turns wait`, headless approval policy (today a headless ask is silently denied).
4. P2 `--quiet`, `--no-input`, `@last` ids, stdin on `memory add`, `attach`, `ai chat`.
5. P2 Docs: generate the CLI.md Commands table from COMMANDS and check it; add examples and group help.
6. P2 Exit codes for 408/429/503/504; verify Ctrl-C exit; pass `io.signal` to all calls.
7. P2 Reconnect flags and note; resolve the doc contradiction (Rest.ts:26 vs Socket.ts:473).
8. P2 Tests for untested commands (see 3.10).
9. P3 Aliases, uniform `--yes`, `--token-file`, fish and dynamic completion, `--output` formats.

## 6. App-only features (no CLI equivalent today)

Note: several of these have a partial CLI form through `agha commands run <sid> /name` (rename, archive/restore, label, regenerate/retry on the head turn, steer inject, stop, model, reasoning, step limit, approval mode, pwd); see section 1.

- Message actions: regenerate, edit-and-regenerate, branch, rate, model-call cost view (A/screens/chat/ChatScreen.tsx:145-165).
- Live queue panel with promote, withdraw, edit lease (A/features/chat/useQueue.ts:146-160).
- Timeline tree and switching; summaries; sub-agent panel; context meter; usage charts.
- Composer selectors: model, permission mode, agent chip with binding history.
- Session settings editor with origin of each value; type settings editor with versions.
- Trace viewer and Save trace; labels manager; folders tab; model catalogue editor with connection test.
- Agents, prompt library and operation prompt editors; skills tab (inspect, trust, upload zip); MCP panel.
- Native notifications for approvals; live feed with reconnect; concurrent typing while a turn runs.
- Plugin UI slots, command palette, theme, sidecar management, demo mode (not applicable to a terminal).
- The model API client exists in the app (`useAi`) but has no call site.

## 7. How to add a command (conventions)

Recipe, in order (from conventions investigator; `C/Command.ts:23-42`, `C/Table.ts:10-42`):
1. Pick the SDK call: protocol def in `packages/protocol/src/methods/<Group>.ts`, SDK path camelCase (`client.prompts.list`), params camelCase (SDK converts to snake_case wire).
2. Edit or create `apps/agent-harness-cli/src/commands/<Group>.ts` (PascalCase file). Imports: `flag`, `Command` from `../Command`; `UsageError` from `../Args`; `orNone, renderPairs, renderTable, shorten` from `../Format`. Each command: `{ path:[group,verb], summary (non-empty), usage:'<id>', min, max (counts only args after path words), client:true, flags:[...], examples?, run(ctx) }`. Export `<GROUP>_COMMANDS: readonly Command[]`. Models: `commands/Sessions.ts` operationsList (161-209) for lists, operationsGet (211-241) for detail, rm (87-106) for destructive.
3. New group only: import and spread into `COMMANDS` in `src/Table.ts`. Dispatch, help, completion all read the table; nothing else to register.
4. Test: add a ROWS entry in `tests/cli/Commands.test.ts` (argv, script keyed by dotted method with camelCase answer, expected method, snake_case wire params, human substrings, json subset). Add a separate `test()` only for extra logic (declined confirm makes no call, bad flag exit 2, file IO, stream via `cli(argv,{streams})`). Parse.test.ts checks path uniqueness, summary, `--help`, completion automatically.
5. Docs: update the `## Commands` table of `docs/CLI.md` (lines 30-47); new doc pages go in `docs/README.md`.
6. Verify: `bun test tests/cli`, `bun run test:guards`, `bun run docs:check`, `bun run --cwd apps/agent-harness-cli typecheck`. One full `bun test` at a time; long runs in background with log and timeout (AGENTS.md).

Conventions:
- Data to stdout via `ctx.print(value, humanFn)`; JSON is the SDK result unchanged (camelCase). Notes via `ctx.note` (stderr), suppressed under `--json` when not data. Errors: throw `UsageError` (exit 2) for local validation; never `process.exit`; let server errors propagate for the right exit class; return a number from `run()` only for non-error codes (doctor 1, run 9).
- Lists: `renderTable` plus `orNone(..., 'things')`; details: `renderPairs`; `--limit`/`--cursor` and `more: --cursor X`.
- Destructive: `flag('yes','boolean','Do not ask',{short:'y'})` and `io.readLine('... [y/N] ')`, decline throws `UsageError` with no call (model: `sessions rm`; `files rm` does not confirm).
- Flags: kebab-case, kinds boolean/string/number/list; globals reserved (`json url token profile local plugins agent-model files tenant verbose help`); `--files` is a global flag (`C/Command.ts:55`), so do not name a body flag `--file` carelessly (prefer `--in` or `--from-file`). Enum flags validated in `run()`; take choices from protocol enums. Optional params via conditional spread (exactOptionalPropertyTypes).
- Verbs: new groups use `ls/show/rm/add/edit/set/export`; `memory` and `operations` use `get`; `operations list` is the one `list`.
- Wire constants (SearchMode, event kinds, error codes, operation ids) imported from `@agent-harness/protocol`, never literals; CLI imports only SDK and protocol (`T/Guards.test.ts:9-33`); do not add to `tests/guards/ratchet-exceptions.json`.
- Streaming: `for await (const line of client.x.watch(params,{signal:io.signal}))`, one JSON line per event under `--json`, abort ends normally; test via `streams`.
- Under `--local`, a method works if the API app binds it; otherwise exit 8; no special-casing. Commands without an in-process transport set `needsServer:true`.
- Never print `settings.token`; output is redacted by `Main`.
- Not verified by investigators: Info.ts, Profiles.ts, Memory.ts (beyond the head), Ai.ts and Run.ts in full. Since verified: `files rm` and `memory rm` do not prompt.

## 8. Phased implementation plan

Rules for every step: follow section 7 recipe; one ROWS entry per command; update docs/CLI.md; run the four checks. Steps within a phase are independent unless stated, and can be given to separate swarm agents (each touching distinct command files; `Table.ts`, `docs/CLI.md` and `tests/cli/Commands.test.ts` are shared, so merge serially).

### Phase 0: foundations (blocks later phases)
- **0.1 Input/output helper.** Files: `C/Io.ts` (or new `C/Input.ts`), a unit test. Reads `<file|->` (ENOENT to UsageError), writes `--out`, refuses binary to a TTY. Acceptance: helper tests for file, stdin, missing file, `--out`.
- **0.2 Pagination helper.** Files: `C/Format.ts` or new `C/Page.ts`, then `commands/{Files,Memory,Approvals,Info,Commands,Sessions}.ts`. Adds `--limit --cursor --all` and the `more:` note to files ls, memory ls, approvals ls, models, commands ls, tombstones ls, transcript. Acceptance: table rows assert limit/cursor params; `--all` follows two pages in a test; `--json` merged.
- **0.3 Watch helper.** Files: new `C/Watch.ts`. `watch(ctx, stream)` prints compact JSON lines `{cursor,event}` or readable lines, honours `io.signal`, exit codes ok/network/130, reconnect note. Acceptance: test with `streams` fake, abort ends cleanly.
- **0.4 Global flags.** Files: `C/Command.ts`, `C/Main.ts`, `C/Io.ts`. `--quiet/-q`, `--no-input`; Exit.ts add 408/429/503/504. Acceptance: tests for note suppression and prompt refusal exit 2.
- **0.5 Docs check.** Files: `scripts/CheckDocs.ts` or a test in `tests/cli`; generate or verify `docs/CLI.md` Commands table against COMMANDS. Acceptance: test fails when a command is missing from the doc.

### Phase 1 (P1)
- **1.1 Session control.** Files: `commands/Sessions.ts`. Completes the partial `sessions update` (active timeline, multi-label edit/unset, empty-title clear; + aliases) and `settings set` (arbitrary key set/unset, `--replace`, `--expected-version`, `--file`); adds `timelines`, `usage`, `transcript` (paged), `settings show`. Acceptance: rows for each, wire params asserted, `settings set` expected-version covered.
- **1.2 Turn control.** Files: new `commands/Turns.ts` (`TURN_COMMANDS`, register in Table.ts), `C/Turn.ts`. Adds `turns ls|show|follow|wait`, `follow` alias; completes the partial `turns cancel` (`--reason`, `--clear-queue`, a chosen turn; `/stop` exists via commands run); `run --detach`, per-turn flags on run/chat (`--timeline --model --reasoning --instructions --idempotency-key --metadata`), queue request id printed. Acceptance: detach prints ids and exits 0; `turns wait` exit 0/9/124; follow uses `after`.
- **1.3 Queue and regenerate.** Files: new `commands/Queue.ts`, `Sessions.ts`. Adds `queue ls|rm`, `sessions edit`; completes the partial `sessions regenerate` (chosen turn, `--timeline`, `--instructions`, follow the new turn via runTurn-style; head-turn `/regenerate` and `/retry` exist via commands run). Depends on 1.2. Acceptance: regenerate follows the returned turn; edit reads `-`.
- **1.4 Run/approval policy and agent binding.** Files: `commands/Run.ts`, `C/Turn.ts`, `commands/Sessions.ts`. `--on-approval`, `--timeout`, `--output`; `--agent` sends `agent` binding (keep legacy flag). Acceptance: headless run with `--on-approval no` and `wait` tested; create params show `agent`.
- **1.5 Discovery commands.** Files: new `commands/Agents.ts`, `Skills.ts`, `Tools.ts`, `Mcp.ts`, `Marketplace.ts`, `Types.ts`. `agents ls|show`, `skills ls|show`, `tools ls|show`, `mcp ls`, `marketplace ls`, `session-types ls`. Acceptance: one row each, human table columns asserted.
- **1.6 Usage and traces.** Files: new `commands/Usage.ts`, `Trace.ts`. `usage` with all filters, `trace read` ndjson to stdout or `--out`. Acceptance: params mapped to snake_case; ndjson passes through.
- **1.7 Search and read.** Files: `commands/Memory.ts` (search), new `commands/History.ts`. Full filters for history.search and memory.search; `sessions read`; `memory labels ls`. Acceptance: repeatable flags produce arrays; hit path accepted by `sessions read`.
- **1.8 Watch commands P1.** Files: new `commands/Watch.ts`. `sessions watch`, `approvals watch|wait`. Depends on 0.3. Acceptance: stream fakes; `approvals wait` exits on first ask or timeout (confirm server push works first).

### Phase 2 (P2)
- **2.1 Admin writes via files.** `agents save|rm|import|export`, `commands show|save|rm|import|export`, `skills export`, `session-types show|settings show|set`, `models catalogue show|apply|test`, `usage active`, `explain --session --call`. Depends on 0.1.
- **2.2 Operator and ops.** `jobs ls|show|cancel|watch|wait`, `folders ls|add|rm`, `trace show|session`, `health`, `info`/`version --server`, `mcp connect|disconnect|rm`, `marketplace inspect|add`, `plugins ls`.
- **2.3 Memory.** `memory labels add|edit|rm`, `members`, `import`, `export --all`, `--tags-mode`, `--clear-tags`, tombstone flags.
- **2.4 Session extras.** `sessions agent show|bind|unbind`, `children`, `summaries`, `context`, `new`, `sessions ls` filters, `turns calls`, completing the partial `turns steer` (`--mode redirect`, `--reason`, `--when-idle`, structured output; `/steer` inject exists via commands run), `feedback rate`, `approvals answer --reply`, `sessions tail`.
- **2.5 AI.** Fix Ctrl-C signal and `--json --stream` on `ai chat`; add `ai call`, `embed`, `image`, `video` (+ jobs wait), `speech`, `transcribe` (verify server route first), `--file`, `--out`, `--kind`.
- **2.6 Chat REPL.** Effort S for the routing: send any `/name` line of the REPL to `client.commands.run` (server-side actions already work there; client-only actions have no CLI form). `--continue`, `--timeline`, non-blocking input are separate extras. The routing does not depend on the other steps; the slash forms of new commands do (1.2, 1.3, 2.4). Acceptance: REPL tests with injected stdin.
- **2.7 Cross-cutting.** `@last` ids, group help and examples, reconnect flags, Ctrl-C cancel-only-current-turn, tests for untested commands.

### Phase 3 (P3)
Remaining rows: aliases, uniform `--yes`, `--token-file`, fish and dynamic completion, `--output` formats, prompts.*, marketplace update/rm/enable/upload, mcp loading, `ui contributions`, `admin drain|files collect|shutdown|events`, `memory watch|tag`, feedback show/rm/edit, agent history, workspace (partial via `/pwd`), responses/messages/rerank/decide/extract, per-kind models.

## 9. Open questions for the owner (ranked)

1. Should `--agent` on run/chat switch to the catalogue binding (`agent`) and keep the legacy ref under a new flag? This is a behaviour change.
2. Is the CLI meant to be a full management tool (all 144 methods) or a data-plane tool plus a small admin set? This decides how much of P2 and P3 is built.
3. Does `approvals.watch` work end to end on the server (the app polls because of "no host event source yet")? Block `approvals wait` on this answer.
4. Name for following a running turn: `turns follow` plus `follow` alias, given that `attach` already means file upload. Rename `attach`?
5. `usage` and `models catalogue` placement: does `models <address>` allow subcommands? If not, name it `model-catalogue`.
6. Headless approval default: should an unanswered ask in `run` deny silently (today) or fail with a non-zero exit? Default for `--on-approval`.
7. Is a protocol method needed to follow a whole session feed for `sessions tail`, or is sessions.watch plus turns.follow acceptable?
8. Transcription over the model API: does the server accept audio in JSON (base64) or multipart? SDK sends JSON only.
9. Should the docs Commands table be generated from COMMANDS (and checked in `docs:check`)?
10. memory.watch has no `after`, so reconnect loses events: add a cursor to the protocol or accept gaps?
11. Priorities for the model API commands: all P2/P3 here assume the harness API comes first. Confirm.
