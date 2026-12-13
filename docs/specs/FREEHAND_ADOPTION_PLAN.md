# FreeHand adoption: seven things worth taking, each measured before it ships

Status: built and proven on the branch `feat/freehand-adoption` (not yet in `main`); the `minimal` agent (F5, item 2) was built and then removed at the owner's decision ("ignore the minimal agent. It is not relevant for our harness. I didn't want it added. Remove it."), together with its two agent file keys `system_prompt` and `settings`, its prompt, its WebView2 spec, its evidence gate rows and the bench arms A2 and A3. Shipped: item 1 (F1, bash output spilled to a file), item 3 (F6a to F6c, the per-turn snapshot service, the `turn_changes` wire, the Changes pane with undo, and F6d, "Accept edits" allows bash inside the session folder), item 4 (F2, long timeout and detached jobs), item 5 (F3, the meter note), item 6 (F4, errors as information: tests and docs) and item 7 (F0, the evidence rule, the guard and the bench script with the arms A0 and A1). Item 2 (the short descriptive prompt) is dropped with F5. How it works is in `docs/CHANGES.md` and the pages it names. Proven live on Haiku on 2026-12-12: the WebView2 specs Changes (5/5), Dock (10/10), DockPresets (13/13), DockFit, Terminal, Composer and SubAgentRow all passed. Not proven live: the spill to a file (F1), the meter note (F3) and the `tell_model` setting of `approvals.on_deny` (F4) have unit tests only; the bench has never run against a model (no `FREEHAND_BENCH_<date>.md` report exists) and `bun run golden:fast` and `bun run golden` were not run for this plan. Owner approved scope on 2026-12-12 (phases F0 to F7); item 2 was later removed. Written against `main` at 95e40624. Sections 2 to 9 keep the plan as it was written, with the `minimal` parts marked removed.

FreeHand (FH) is a Python agent harness with one `bash` tool and a seven line prompt. Source: `references/FreeHand/` (read only, gitignored; cited here as `references/FreeHand/<path>:line`, it is not in the repository). Its benchmark numbers are the authors' own and are not relied on (see 9).

## 1. Goal and scope

The owner's rule: take only what is beneficial, not everything. Seven items are approved; the rest of FH is in section 8 (Not adopted).

| Item | What | Phase |
|---|---|---|
| 1 | Large `bash` output spilled to a file; the cut marker carries the path | F1 |
| 2 | A short descriptive prompt aimed at bash, for a shipped `minimal` agent | dropped (F5 removed) |
| 3 | A per-turn folder snapshot, a Changes feed and undo (a host service); "Accept edits" redefined for bash | F6 |
| 4 | Long-running bash: a higher timeout cap and detached-job guidance | F2 |
| 5 | A one-line meter per turn (context, cost, elapsed), one pure formatter | F3 |
| 6 | Errors as information: review the gaps, fix them | F4 |
| 7 | The evidence gate: no change to prompt, tool text, meter or notes without benchmark evidence | F0 |

What changes in the loop is small. The graph stays `generate -> approval -> ask -> run_tools` with close, budget, cancel and steering.

```mermaid
flowchart LR
    subgraph same[unchanged loop]
      G[generate] --> A[approval] --> K[ask] --> R[run tools] --> G
    end
    N[meter note, F3] -. leading note of the user turn .-> G
    R -- spill file, F1 --> FS[(output file)]
    R -- per-turn snapshot, F6 --> S[(hidden git)]
    S --> C[Changes feed and undo]
```

## 2. What the code says today (verified)

| Question | Answer | Source |
|---|---|---|
| Can an agent definition switch graph nodes off? | No. The graph is built from the session settings (`chatGraph(config)`): Summarize from `summaries` settings, CatalogCheck from `operations` `catalogue.select`, title and facts from their aspects. An agent definition contributes only model, reasoning, `budget`, `approvals.autoApprove`, `tools.enabled`, `deny_commands`, `shell_profile` | `packages/sessions/src/graphs/Chat.ts:20-38`, `packages/sessions/src/graphs/Compaction.ts:28-31,86-88`, `packages/sessions/src/SettingsLadder.ts:263-283` |
| Can an agent definition replace the system prompt? | No (and it still cannot: the keys that would have allowed it were removed with `minimal`). Its `instructions` are appended after the system prompt. A whole-prompt replace exists only per install (`system_prompt.md` in the app data folder) | `packages/host/src/BoundAgent.ts:6-8,27-28`, `docs/SYSTEM_PROMPT.md:9-11` |
| How do `builder` and `explorer` look? | A YAML file: `version`, `agent`, `description`, `instructions`, `tools.enabled`; shipped in `config/agents/` | `config/agents/builder.agent.yaml:1-15`, `docs/AGENTS.md:20-33` |
| What does `bash` do now? | Default 120 s, at most 600 s, kills the tree; output kept to 30,000 bytes head and tail with a `[N bytes cut]` marker, the middle is lost; not path guarded, not a sandbox | `packages/agent/src/tools/Bash.ts:23-36,52,111`, `packages/agent/src/tools/Shell.ts:98-135,173-215` |
| Which shell? | Windows: `pwsh`, else `powershell.exe`, else `cmd.exe`; `git_bash` and `wsl` exist as kinds but `chooseShell` never picks them | `packages/agent/src/tools/Shell.ts:5-12,38-50` |
| What asks for approval? | `classifyCommand` gives `safe`, `risky`, `unsure`; `bashUnasked` lets a `safe` command (or any command in a full-access folder) run unasked | `packages/agent/src/tools/ShellRisk.ts:34-35,205`, `packages/agent/src/tools/Bash.ts:58-60` |
| "Accept edits" | `permissionsOf` = mode `manual` plus `allow: ["write_file","edit_file","move_file"]`; `choiceOfConfig` reads it back by that list. A bash-only agent has nothing in the list to allow | `apps/agent-harness-app/src/features/chat/PermissionMode.ts:31-60` |
| Is there a snapshot, diff or undo of the folder? | None found. `GitNote` is a one-off start-of-session summary; `lineDiff` serves prompt and version compare | `packages/host/src/GitNote.ts:12`, `packages/protocol/src/Diff.ts:7`, `apps/agent-harness-app/src/features/history/VersionCompare.tsx` (unverified: no other consumer was searched) |
| Where do notes ride? | A leading `<note name=...>` text part of the turn's user message, written when it differs from the last note of that name; sources in `NOTE_SOURCES`, gated by the session setting `notes.enabled` | `packages/agent/src/TurnNote.ts:7-19,29-31`, `packages/host/src/Notes.ts:44-56`, `packages/host/src/NoteName.ts:2-12` |
| Where do context size and cost come from? | `measureContext` reads the composition stored with the last model call (provider count when known, else an estimate); cost is priced per call from the offering's pricing, `null` when unpriced (never a silent 0) | `packages/sessions/src/services/SessionContext.ts:1-16`, `packages/host/src/methods/Sessions.ts:80`, `packages/sessions/src/Usage.ts:9-20`, `docs/APP.md:466-468` |
| A denial | `approvals.onDeny` is `end_turn` by default (a no stops the turn) or `tell_model` (the denial is the tool result and the loop goes on) | `packages/agent/src/records/AgentConfig.ts:60-77`, `packages/agent/src/Agent.ts:930`, `packages/agent/src/default/nodes/Approval.ts:10-18` |
| An existing name to avoid | `host.changes()` / `DomainChange` is the event-bus view for `*.watch`, not a file change feed | `packages/host/src/methods/Changes.ts:1-37` |
| Golden machinery | `bun run golden`, tiers, `--calibrate=N`, `--max-usd`, `--live-jobs`, `AGH_E2E_MODEL`; reports in `docs/specs/reports/` (`scripts/CacheBaseline.ts` is the precedent for a measuring script) | `docs/GOLDEN.md:1-60`, `scripts/Golden.ts`, `scripts/CacheBaseline.ts` |

Consequence: "heavy nodes off" would have meant switching off `summaries`, `catalogue.select` and `memory.extract` in the session settings; the graph code is untouched. This went with `minimal` and is not built.

## 3. Decisions

| # | Decision | State | Note |
|---|---|---|---|
| D1 | Adopt only the seven items; not FH as a whole | settled | owner, 2026-12-12 |
| D2 | Home of the short prompt agent: a shipped agent file | dropped (F5 removed) | owner, 2026-12-12 |
| D3 | The short prompt agent runs the same graph without the heavy optional nodes | dropped (F5 removed) | owner, 2026-12-12 |
| D4 | Windows: the machine's own shell (pwsh preferred); Git Bash opt-in; approvals stay | settled | no bundled POSIX toolset |
| D5 | Approvals stay; FH's no-approval stance is not adopted | settled | |
| D6 | The grid and shell work is parked and unrelated | settled | |
| D7 | The agent file gets `system_prompt: replace` | dropped (F5 removed) | owner, 2026-12-12 |
| D8 | The agent file gets a sparse `settings` overlay | dropped (F5 removed) | owner, 2026-12-12 |
| D9 | Spill files live outside the working folder (app data, `tool-output/<session>/`), so they never enter the F6 snapshot | open, default yes | the file tools' folder guard cannot read them; `grep`/`sed` through bash can (bash is not path guarded) |
| D10 | Spill cap: stop writing past 50 MB, say so in the marker | open, default 50 MB | |
| D11 | New timeout cap 3600 s (default stays 120 s), not "no cap" | open, default 3600 | `timeoutSeconds` of the tool is `MAX_SECONDS + 15` (`Bash.ts:111`) and the turn budget has `maxSeconds` |
| D12 | The meter is a turn note (once per turn, in the user message), not a line per model call | open, default per turn | cache safe: stored with the message and replayed byte for byte (`TurnNote.ts:14-19`). FH appends per call (`references/FreeHand/src/freehand/runtime/agent.py:1602-1608`); a per-call line needs a different, harder mechanism |
| D13 | Elapsed in the meter = since the session's first turn | open, default yes | |
| D14 | Snapshot storage: a hidden git repo per session outside the folder, one ref per turn; no database table | open, default no table | a table means an entity and migrations in three backends (`packages/storage-mikro-*`) |
| D15 | Snapshot scope: the session's working folder, and per task-folder repo when the session has one | open, default working folder first | concurrent sub-agents in one folder make attribution unsafe (FH refuses undo then, `references/FreeHand/docs/workbench.md:83-84`); we snapshot per session and mark overlap |
| D16 | "Accept edits" for bash = commands whose every write target is statically inside the session folder (redirects, `sed -i`, `mv`/`cp`/`rm`/`Set-Content`/`Out-File` operands); anything else asks | open, default yes | represented as one new `allow` entry `bash:inside_folder` that `bashUnasked` reads |
| D17 | Evidence rule for shipping the short prompt agent | dropped (F5 removed) | owner, 2026-12-12 |
| D18 | `ask_user_question` stays in the short prompt agent | dropped (F5 removed) | owner, 2026-12-12 |
| D19 | Frontier model for the benchmark | open | the owner names it; AWS credentials are ambient, Haiku for every live run that is not the frontier arm |
| D20 | Follow-up (not in this plan): an optional `context.decide` side call as a new operations aspect (the decision endpoint, chat as fallback) | open, owner deciding | our transcript is never rewritten (`docs/COMPACTION.md:9-12`) |

## 4. Phases

Rules for every phase, as in AGENTS.md: tests short and focused, cases of one rule in a table, delete the tests of what a change removes; wire strings have one home and are imported; `bun run test:guards` and `bun run docs:check` green; `bun run protocol:generate` when the wire changes; long runs in the background with a log. Effort is an estimate of mine, in working days, not measured.

```mermaid
flowchart TD
    F0[F0 Evidence gate and bench] --> F7[F7 Docs, proof, defaults decision]
    F1[F1 Spill to file] --> F7
    F2[F2 Long-running bash] --> F7
    F3[F3 Meter line] --> F7
    F4[F4 Errors as information] --> F7
    F6[F6 Turn changes, undo, Accept edits] --> F7
```

F0 to F4 are independent of one another; F6 is independent of the bash decision.

### F0 The evidence gate and the benchmark (item 7)

- **Scope.** (a) A rule in `AGENTS.md`: a change to the system prompt, a tool description, the meter line or a note text needs a benchmark report first. (b) `tests/guards/EvidenceGate.test.ts`, table-driven: each guarded text (`config/system_prompt.md`, `bashDescription` output, the meter format, each note's fixed text) has a row in `tests/guards/evidence-gate.json` with a hash of its text and the path of a report in `docs/specs/reports/`; the guard fails when a hash differs from the row, so changing the text means updating the row and naming a report that exists. The list may only be added to, as the ratchet is. (c) The bench: `tests/golden/bench/Tasks.ts` (a table: id, seed files, prompt, deterministic checker; start with 8 tasks, grow to about 20) and `scripts/Bench.ts` (arms, N, models, `--max-usd`, per-run log line with elapsed seconds, `STALE:` exit on a log that stops growing), writing `docs/specs/reports/FREEHAND_BENCH_<date>.md`. Reuse `AGH_E2E_MODEL`, the lock and the isolation of `scripts/Golden.ts`.
- **Arms** (same model, same seed, same task list): A0 the shipped desktop config; A1 `tools: [bash]` only (one config line, `config/plugins.desktop.yaml:40`) (the arms A2 and A3, the short prompt and the meter, went with F5 and were removed). A0 and A1 can run before any code lands.
- **Tasks**: the file-tool cases of G10 run bash-only, a G20b-style repo edit, a G64-style shell task, plus scripted repo tasks with checkers. At least two Windows-hostile cases: a file with a BOM and CRLF edited in place, and a path with spaces (the known PowerShell 5.1 BOM hazard, `config/skills/agha-shell-files/references/windows-powershell.md:11-30`).
- **Metrics**: success rate with an interval; input, cached and output tokens and cost at our price table; turns and calls per tool; wall clock; peak context; shell dialect errors, timeouts and approvals asked or denied per task (the friction of bash-only).
- **Models**: one frontier model (D19) and Haiku. N >= 5 per task and arm. A run of 8 tasks x 4 arms x 5 trials x 2 models is 320 runs: cap with `--max-usd` and start with Haiku only.
- **Wire, contract, config**: none.
- **Tests**: the guard (one table); the bench's pure parts (task checker, report table, interval) as a table test; no live call in `bun test`.
- **Docs**: `docs/GOLDEN.md` (a short "Benchmark" section), `AGENTS.md`, `docs/specs/reports/` entry per run.
- **Live proof**: the bench run is the proof; Haiku only unless D19 names a frontier model.
- **Effort**: 3 to 4 days (two arms).
- **Acceptance**: the guard fails on an edited prompt without a new row; one A0 versus A1 report exists, with N >= 5.
- **Kill**: if the 8 tasks cannot separate A0 from A1 at N = 5 (intervals overlap on every task), grow the task list before any claim about bash only.

### F1 Spill large output to a file (item 1)

- **Scope.** `OutputCap` (`Shell.ts:98-135`) also streams every chunk to a file; when nothing was cut the file is deleted at finish. The marker becomes `... [<n> bytes cut; full output in <path>] ...` and the status line stays `[exit N in X s]`. `bashDescription` says the marker carries a path the model can `grep`, `sed` or `Get-Content`.
- **Files.** `packages/agent/src/tools/Shell.ts` (`ShellRun.spill`, `ShellResult.spillPath`), `Bash.ts` (`BashOptions.spillDir`, like `checkouts`: `Bash.ts:41-45`), `Builtin.ts` and the host that mounts the builtin tools (where the app data folder is known; unverified which file passes options). Cleanup with the session (delete) and a 7 day sweep (default, D9/D10 open).
- **Wire, contract, config**: none on the wire. A host option for the spill folder; the cap D10.
- **Security.** The path is outside the working folder, written by us, never a secret place; the `builtin:secret_path_guard` hook must not block reading it (check `BuiltinHooks.ts:165` text matching); output is scrubbed of nothing new (the environment was already scrubbed, `ShellRules.ts:10-22`).
- **Tests** (`tests/agent/Bash.test.ts`, table of output size against {cut, file kept, marker text}): under the cap no file; over the cap file equals the full output byte for byte, marker names it; past D10 the marker says the file is incomplete; abort and timeout keep the file. Delete nothing; the old marker assertion is updated.
- **Docs**: `docs/PLUGINS.md` (the `bash` entry), `docs/CONFIGURATION.md` if an option is named.
- **Live proof**: none needed; a unit proof with a 200 KB output. Optional Haiku check inside the F0 bench (a task that needs the middle of a long log).
- **Effort**: 1.5 days. **Depends on**: nothing.
- **Risk**: a long-running job still writing makes the file grow after the call ends; only the call's own pipes are copied, so it stops with the call.

### F2 Long-running bash (item 4)

- **Scope.** `MAX_SECONDS` 600 to 3600 (D11), tool `timeoutSeconds` follows (`Bash.ts:33-34,111`); the description teaches a detached job whose output goes to a file, per shell. PowerShell: `Start-Process -WindowStyle Hidden -RedirectStandardOutput <log> -RedirectStandardError <err> ...`; bash: `nohup CMD > LOG 2>&1 &` (FH's one line, `references/FreeHand/src/freehand/runtime/agent.py:306`). The description is chosen from `ShellKind` (one table: kind to idiom), because the tool is named `bash` but speaks PowerShell on Windows (`Bash.ts:47-55`).
- **Why redirect to a file**: pipes held by a backgrounded child keep the call open until the timeout; `Shell.ts:173-215` destroys them only 2 s after a kill (reading, unverified by test).
- **Files**: `Bash.ts`, `Shell.ts` (the idiom table beside `LABELS`), a budget check (`limits.maxSeconds` for the turn against a 3600 s call: unverified how `Budget.ts` counts a running tool).
- **Wire, contract, config**: none.
- **Tests** (table, per `ShellKind`): the description contains that kind's idiom and not another's; a call with `timeout_seconds: 3600` is accepted and 3601 is clamped; a Windows-only test that a `Start-Process` job outliving the shell does not hold the call (run on this machine; unverified whether the job survives `taskkill /T` of its parent, so the test decides the idiom text).
- **Docs**: `docs/PLUGINS.md`; `docs/APP.md` if the approval text names the limit.
- **Live proof**: none; a local test with a 20 s sleep job. 
- **Effort**: 1.5 days. **Depends on**: nothing (the Windows test may change the idiom).
- **Built (s2)**: cap 3600 (`clampSeconds`), `DETACHED_IDIOMS`, the description sentence, tests. Finding: on Windows PowerShell 5 `Start-Process -RedirectStandardOutput` makes the call last as long as the job (the child inherits the call's pipes), so the PowerShell idiom puts the redirect inside `cmd.exe /c`; that job outlives the shell on a normal exit and dies with `taskkill /T` only when the parent is still alive. Budget: `elapsedSeconds` is wall-clock, judged between steps (`Budget.ts`), so a 3600 s call is not interrupted by `maxSeconds` and can overrun it.

### F3 The meter line (item 5)

- **Scope.** A pure formatter `formatMeter({ turn, contextTokens, windowTokens, costUsd, elapsedMs })` returning one line, for example `[meter] turn 7 | context 79k / 200k tokens (40%) | cost $0.42 | 12 min elapsed`. Unknown window prints `context 79k tokens`; unpriced cost prints `cost n/a` (never `$0`, `Usage.ts:15-19`); numbers round to a fixed rule (k for thousands, two decimals for dollars, whole minutes).
- **Source**: the numbers the app already computes (`measureContext`, `SessionContext.ts`; cost from the usage records), read at the start of a turn, so they are those of the previous call. Turn one has no previous call: the line is left out, not zeros.
- **Files**: `packages/host/src/MeterNote.ts` (formatter and source), `NoteName.Meter = "meter"` in `NoteName.ts`, one row in `NOTE_SOURCES` gated by `notes.enabled`. Not in `DEFAULT_NOTES_ENABLED`: shipped agents are unchanged; a person turns it on in `notes.enabled`.
- **Wire, contract, config**: the note name is a new member of an existing enum; no protocol change. `notes.enabled` already exists.
- **Tests** (`tests/host/MeterNote.test.ts`, one table): rows of (turn, context, window, cost, elapsed) to the exact line: no window, unpriced, 999 vs 1000 tokens, over 100 percent, under a minute, over an hour, turn one. One test that the source skips the note on turn one.
- **Docs**: `docs/SYSTEM_PROMPT.md` or the notes page (the note list); `docs/APP.md` (the meter ring and this line are one number, say so).
- **Live proof**: none. The effect is not measured (the arm that would have measured it, A3, was removed) and is not claimed.
- **Effort**: 1.5 days. **Depends on**: nothing; it is guarded by F0's row for its text.
- **Risk**: a per-turn note differs every turn, so each user message grows by about 30 tokens; it is cache safe (stored with the message), but it adds up in a long session. Not measured.

### F4 Errors as information (item 6)

A review phase with fixes, not a design. The checklist, each row proven by a test or a recorded finding:

| Case | Expected | Known today |
|---|---|---|
| A failing command | exit code and output are the result, the loop goes on | true: `Bash.ts:23-24,94-101` |
| A tool throws or is refused (input, secret path, outside root) | plain text result for the model, the loop goes on | `AiToolFailure` becomes a failed call result (`RunTools.ts:135-146`); each kind to be checked by a test |
| A rejected `edit_file` (`no_match`, `ambiguous`, `too_large`) | the error code and a hint as text | contract in `EditFile.ts:15-27` |
| A person's no | the model is told and the loop goes on | NOT the default: `onDeny` is `end_turn` (`Agent.ts:930`), `tell_model` exists |
| A call cut off by output limits, or context overflow | the model is told what to do, or the request is shrunk | `Recovery.ts:1-30` exists |
| A steering message (interrupt) | said to the model as a user message, the turn takes it | `Steering.ts:1-8` |
| A cancel | the only thing that stops the turn; every open call is closed | `Close.ts:1-12` |
| A timeout | text with the limit, no exit code | `Bash.ts:96-98` |

- **Decision inside F4** (not taken: its only user, `minimal`, was removed; the shipped agents keep `end_turn`): whether an agent sets `approvals.on_deny: tell_model`. The shipped system prompt already says "a no is final: say what you needed, then stop or offer another way" (`config/system_prompt.md`, Approvals), which fits `tell_model`. The shipped agents stay as they are until data says otherwise.
- **Files**: tests first (`tests/agent/Bash.test.ts`, `EditFile` and `DefaultApproval` tests already exist: extend, do not add a new file per row); fixes only where a row fails.
- **Tests**: one table-driven test "every failure kind reaches the model as text" over the tool error kinds (`AiToolErrorKind`, `Contract.ts:28-43`); one scenario for steering during a tool batch; reuse `EngineSteering.test.ts`.
- **Wire, contract, config**: none expected; a fix that needs one is its own step.
- **Docs**: `docs/AGENT_LOOP.md` (a short "what stops a turn" list).
- **Live proof**: none.
- **Effort**: 2 days. **Depends on**: nothing.

### F5 The `minimal` agent (item 2): removed

Built and then removed at the owner's decision on 2026-12-12 ("ignore the minimal agent. It is not relevant for our harness. I didn't want it added. Remove it."). What it was: the agent file keys `system_prompt: replace | append` and a sparse `settings` overlay (`operations`, `notes.enabled`), a shipped `config/agents/minimal.agent.yaml` with a 6 line prompt, bash and `ask_user_question` only, the bench arms A2 and A3, a WebView2 spec and two evidence gate rows. All of it is deleted. Kept from that work because it is a general fix: the host no longer reports `ask_user_question` as a missing tool of an agent (`missingOf`), and an agent that names an `instructionsFile` has that file's text snapshotted as its instructions at bind (`instructionsText` of the catalogue entry). No decision of this plan depends on F5 any more.

### F6 Per-turn snapshot, Changes feed and undo (item 3)

The large phase. Four steps, in order.

**F6a The snapshot service (host).**
- A host service `TurnSnapshots` in `packages/host/src/` (`Snapshots.ts`): a hidden git repository per session, outside the working folder (`<app data>/snapshots/<session>.git`), `GIT_DIR` set and `--work-tree` the working folder, `add -A`, `commit --allow-empty --no-verify`, one ref per turn (`refs/turns/<turn_id>`). The first checkpoint is taken when the first turn starts, so the first diff has a base; a checkpoint at turn end after `turn.ended` (`EventType.TurnEnded`, mapped in `Changes.ts:44-49`). The git runner is the existing one (`runGit` of `plugin-projects`, used by `GitReader.ts:1-2`).
- Folder: `sessionWorkspace(root, sessionId)` (`packages/host/src/Workspace.ts:20-34`) plus the session's task-folder repos (`ProjectBinding.ts`); a session with no folder has no snapshots and the feed says so (`{ off: reason }`, as FH, `references/FreeHand/src/freehand/control.py:852-869`).
- Left out: files over 1 MB, `node_modules`, `.venv`, `__pycache__`, `.git`, `dist`, `target`, and anything `holdsSecrets` (`FilePaths.ts`, reuse) so a `.env` never enters the store; the home folder or a drive root disables snapshots (FH, `references/FreeHand/src/freehand/snapshots.py:28-34,106-108`).
- Windows points (from the FreeHand study, each to be proven by a test on this machine): `core.fsmonitor=false` and `core.untrackedCache=false` in the hidden repo (a watcher process per folder otherwise); `core.ignorecase` follows the folder, and a rename that only changes case must show as a change; `core.autocrlf=false`, `core.safecrlf=false`, `core.longpaths=true`; `core.hooksPath` pointed at an empty folder so no user hook runs; a lock per session (a lock file with `O_EXCL`, not `flock`, which Windows lacks) so two checkpoints never overlap; the snapshot runs in the background and the first command waits for it only when `add -A` is still running (FH blocks the first command, `snapshots.py:239-258`); a folder over a file count cap (default 50,000) turns snapshots off with a reason.
- Tests (`tests/host/Snapshots.test.ts`, a temp folder, a table of (edit, expected change list)): add, modify, delete, rename, case-only rename, CRLF file, 1 MB and 1 MB + 1 file, an ignored folder, a `.env`, empty turn, a folder with a nested `.git`; a lock test (two concurrent checkpoints serialise); a Windows-only test that no `fsmonitor` process is left.

**F6b The feed, the diff and undo (wire).**
- Methods (snake_case wire, camelCase in TypeScript, the AGENTS.md naming rule): `sessions.turn_changes.list` (per turn: files, added and removed line counts), `sessions.turn_changes.diff` (one file or all: unified hunks, reusing the shape of `DiffLine`, `packages/protocol/src/Diff.ts:4`), `sessions.turn_changes.undo` (a turn, or all turns after a turn). The name `turn_changes` avoids the clash with `DomainChange`/`host.changes()` (section 2). A feed: one new `DomainChange` kind `turn_changes` (`{ seq, kind, sessionId, turnId, files }`) so a client refreshes without polling; carried on `sessions.watch` (`packages/protocol/src/methods/Subscriptions.ts`, unverified which watch carries `turn.*`).
- Undo semantics (FH `docs/workbench.md:70-88`): a line level three-way restore, conflict detection when the person changed the file after the turn ("keeps yours" / "overwrites yours"), refused when another session's snapshots overlap the same folder. First version: file level restore of the files the turn changed, refusing a file changed since (conflict listed, nothing half-applied); line level merge is a follow-up.
- Scope and access: a new scope in `Scopes.ts` (`turn_changes:read`, `turn_changes:undo`); undo is a write, so it needs the same permission as a write in the session and an audit event.
- Constants: the three method names and the scope go in the existing homes (`protocol` method tables, `Scopes.ts`); the feed kind goes beside the other `DomainChange` kinds. No literal in two places (guards, section 7).
- Tests: protocol tests that the methods are in the catalogue and in the generated schema (`protocol:generate` output committed); host tests: list after two turns, undo of the last turn restores bytes, undo refused with a conflict and leaves files as they were, a session with snapshots off answers `off`; one conformance case per method in `tests/conformance`. The SDK and CLI rows (`docs/CLI.md`, `scripts/CliDocTable.ts`) are filled when the methods exist.

**F6c The Changes view (app).** Status: built (app side). `features/changes/` (`Changes.ts` pure parts, `useTurnChanges`, `ChangesPane`, `DiffView`, `TurnChip`), `PaneKind.Changes`, `DockCommand.OpenChanges` (Ctrl+Alt+C) and the "+" menu item; the chip is on the ended turn card. Tests: `tests/app/Changes.test.ts`, `tests/app/ChangesUi.test.tsx`; the WebView2 spec `tests/e2e/Changes.webview2.ts` is written and NOT run (it needs a live model; the orchestrator runs it). How it works: docs/APP.md, "Changes pane and turn chip".
- A Changes pane in the dock (a built-in pane kind in the registry, `DOCK_WORKSPACE_PLAN.md` 5.2; no new plugin slot, so `UI_CONTRACT` (`packages/protocol/src/wire/Ui.ts:11`, currently 8) is not bumped) and a per-turn chip on the turn card ("3 files +12 -4", `features/chat/TurnCard.tsx`). The diff renders with the existing highlighter (`apps/agent-harness-app/src/components/ui/lib/highlighter.tsx`) and `DiffLine`; the list and the undo button call the methods of F6b; an undo asks for a confirmation that names the files.
- Replaces nothing: the bash tool view (`features/chat/Adapter.ts:191-218`) stays, because the model's command is still useful.
- Tests: pure parts in `features/changes/Changes.ts` with a table (turn changes to chip text, conflict to message); a happy-dom render of the list; a WebView2 spec `tests/e2e/Changes.webview2.ts` (Haiku): ask for a file to be created and edited, the chip shows, the diff opens, undo restores, a conflict is shown after a manual edit. Run alone, after `app:sidecar`.

**F6d "Accept edits" for bash (D16).**
- `permissionsOf(AcceptEdits)` writes `allow: [...EDIT_TOOLS, "bash:inside_folder"]` and `choiceOfConfig` accepts either list (`PermissionMode.ts:31-60`); `PERMISSION_ABOUT.accept_edits` says "Files are written, edited and moved in the session folder without asking, including by commands. Everything else asks." The engine side: `bashUnasked` (`Bash.ts:58-60`) gets a third rule: the call's `allow` includes `bash:inside_folder` and a new function `writesInsideFolder(command, root)` says yes. It is conservative: a command with a variable path, a subshell, `cd`, a pipe to a network tool, an install, a delete of the folder root, or a target in a secret place is not accepted and asks. `classifyCommand` (`ShellRisk.ts:205`) stays the first gate; this only widens "risky" to "unasked" for in-folder writes.
- Why safe enough: the snapshot of F6a is the undo; without F6a this step does not ship (dependency).
- Tests: a table (command, shell kind, expected asked or unasked) of about 30 rows for pwsh and bash syntax, including `Set-Content x.txt`, `echo a > ..\x`, `rm -r .`, `sed -i`, a redirect to `$env:USERPROFILE`, a here-string; the `choiceOfConfig` round trip.
- Live proof: part of `Changes.webview2.ts`: with Accept edits a bash write in the folder runs unasked and shows in Changes; a write outside asks.

- **Effort**: F6a 4 days, F6b 3 days, F6c 4 days, F6d 3 days; 14 days in all, with the Windows git points taking the uncertainty. **Depends on**: nothing from the bash items; F6d needs F6a.
- **Kill**: if checkpoint time on a 20,000 file folder exceeds 2 s on this machine, move to checkpoint on demand only (before the first write command and on turn end), not every turn.

### F7 Docs, proof and the defaults decision

- Move how-it-works text into `docs/` pages (a new `docs/CHANGES.md` for the snapshot service, feed and undo; the bash, notes, agents and system prompt pages as listed per phase); add the pages to the index in `docs/README.md`; set this spec's `Status:` to what was built, with the commit.
- Run the WebView2 spec of F6 (Changes) once, alone; run `bun run golden:fast` and, at the owner's gate, `bun run golden`.
- A written decision, not a code change: with the F0 report in hand, do any shipped defaults change (the desktop row of `config/plugins.desktop.yaml:40` to `[bash]`)? Default: no, until the gate shows parity on the weakest supported model. Also fix the stale `docs/APP.md:905` against `plugins.desktop.yaml:40` (the first says file tools only; the second lists `bash` too; which one is current is unverified).
- **Effort**: 2 days.


**F7 outcome: defaults decision (written, no code change).** The shipped defaults do not change. The desktop row of `config/plugins.desktop.yaml:40` stays `tools: [bash, list_files, read_file, write_file, edit_file]` (it already lists `bash` beside the four file tools; the engine default, `DEFAULT_BUILTIN_TOOLS`, is `bash` alone) and is not narrowed to `[bash]` until the F0 bench shows parity on the weakest supported model; that bench has not been run live. The `minimal` agent and the agent keys it needed (D7, D8) were removed at the owner's decision. D9 and D10 (spill outside the folder, `SPILL_MAX_BYTES` 50 MB in `packages/agent/src/tools/Shell.ts`), D11 (cap 3600 s, `MAX_SECONDS` in `Bash.ts`), D12 (meter as a turn note, `packages/host/src/MeterNote.ts`), D14 (hidden git repository per session, no table) and D16 (`writesInsideFolder`) are settled by the build as their defaults say; D19 waits for the live bench; D20 is not in this plan. The stale file-tools sentence of `docs/APP.md` ("The default tools are exactly ...") was corrected to say the engine default is `bash` and the desktop row lists the four file tools.

## 5. Rollout order

1. F0 (rule, guard, bench with A0 and A1) and, in parallel, F1, F2, F3, F4 (small, independent, each its own branch).
2. Run A0 versus A1 on Haiku; read the report; adjust the task list.
3. F6a to F6d in a separate stream from the start (it does not wait for the bash decision); F6d last.
4. F7.

Total about 30 working days of one person; with a swarm the two streams (bash items and F6) run side by side, about 3 weeks of wall clock, bench time not counted.

## 6. Wire, contract and config changes at a glance

| Change | Where | Version effect |
|---|---|---|
| `NoteName.Meter` | `packages/host/src/NoteName.ts` | none |
| `sessions.turn_changes.list/diff/undo`, scopes, `DomainChange` kind | `packages/protocol/src/methods/`, `Scopes.ts`, `packages/host/src/methods/Changes.ts` | additive; the generated schema and SDK change; `UI_CONTRACT` stays 8 |
| `allow` entry `bash:inside_folder` | `PermissionMode.ts`, `Bash.ts` | none on the wire (`allow` is a string list, `Permissions.ts:57`) |
| Bash `timeout_seconds` cap, spill marker | `Bash.ts`, `Shell.ts` | text of a tool result and description: guarded by F0 |

## 7. Ratchet guards and shared constants

- New wire strings have one home: the method names in the protocol tables, the scopes in `Scopes.ts`, the note name in `NoteName`, the allow token as an exported constant next to `EDIT_TOOLS`, the `DomainChange` kind beside its siblings. The literal-guard (`tests/guards/LiteralGuards.test.ts`) and `dup:*` counters in `ratchet-exceptions.json` must not rise; none of this plan's phases may add an exception.
- A new shared helper (the byte-size formatter for the meter, `k` and dollars) must not duplicate an existing one: `DuplicationGuard.test.ts` has `dup:tokenEstimate` and `dup:truncation`; check before writing and reuse `apportion`/the context ring helpers (`features/chat/ContextRing.ts`) where they fit.
- BDD step texts must not repeat (`dup:step`); the F6 steps reuse existing worlds.
- The F0 guard is a new ratchet of its own (`tests/guards/evidence-gate.json`): rows are added, a hash changes only with a report path.
- A feature removed later deletes its tests, steps and fixtures (AGENTS.md); nothing is skipped or commented out.

## 8. Not adopted

| FreeHand idea | Why not |
|---|---|
| No approval, "draw the boundary around FH" (`references/FreeHand/docs/security.md:3-4`) | We ship to desktop users who run webhooks, web pages and MCP content; approvals, `denyCommands`, the secret path guard and the scrubbed environment stay (D5) |
| The model edits its own transcript (`prompt.md:5`) | Our transcript is never rewritten (`docs/COMPACTION.md:9-12`); a later optional `context.decide` side call, as a new operations aspect on the decision endpoint with chat as the fallback, is only noted (D20); the owner is still deciding |
| Dropping `ask_user_question` | We keep it (D18); FH ends a turn with a reply and no tool call |
| The Python runtime, the TUI, ACP and the Copilot bridges | Not our stack; nothing in them is on the approved list |
| macOS and Linux only assumptions (`bash -lc`, ptys, `flock`) | Our app is Windows first; every Windows point is in section 4 |
| A bundled POSIX toolset, a Git Bash default | Opt-in only (D4); revisit only if the bench shows dialect errors dominating |
| Compaction off by default | Out of scope; the window-edge compaction stays as the last resort |

## 9. Risks

| Risk | Handling |
|---|---|
| FH's evidence is first party, bundled (tool, prompt, context, meter, flat price table, `prompt_cache_key=False`, `references/FreeHand/src/freehand/integrations/harbor.py:83-87`), and weaker models lose to their own harness (`references/FreeHand/README.md:182-185`) | Nothing is taken on its numbers: F0 measures each change alone, with intervals, on a frontier model and Haiku |
| Weaker models regress on bash only | shipped defaults stay (F7) |
| PowerShell 5.1 writes a BOM and mangles CRLF through `Set-Content` | Tasks in F0 cover it; the prompt names the shell; `agha-shell-files` stays |
| Approval friction: every bash write asks | F6d, gated on F6a |
| The snapshot costs time and disk on big folders, and git on Windows has quirks | Caps, the off-with-reason path, the Windows points in F6a, the F6 kill rule |
| Spill files fill the disk or hold secrets | 50 MB cap, a sweep, outside the work folder, same scrubbed environment |
| Attribution when sub-agents share a folder | Snapshots per session; overlap marks a turn "shared" and undo refuses (D15) |
| The meter changes model behaviour in ways nobody checked | It is off by default and not measured |
| Doc drift (`docs/APP.md:905`) | Fixed in F7 |

## 10. Not verified

- The FreeHand paper (arXiv 2612.02442) is not in the clone and was not read; its ablations are unknown, so which win comes from the tool, the prompt, the editable transcript or the meter is unknown.
- Whether turning a note on from an agent file is a "widening" under `narrowedAgentLayer` (`SettingsLadder.ts:285-288`), and whether `approvals.on_deny` can be set from an agent file at all today (only `autoApprove` is read, `SettingsLadder.ts:278`).
- Which host file passes options to `builtinTools` (for the spill folder), and whether `builtin:secret_path_guard` would block reading a spill path.
- How the turn budget (`Budget.ts`) counts a tool running for up to 3600 s against `maxSeconds`; whether a `Start-Process` job survives `taskkill /T` of its parent shell.
- That no other snapshot, diff or undo exists in `packages/` or the app (searched by name only), and which watch method carries `turn.*` events.
- That the agent picker needs no change to list a new shipped agent.
- Checkpoint time and disk size on a real 20,000 file folder; the effort numbers are my estimates.
- Which of `docs/APP.md:905` and `config/plugins.desktop.yaml:40` is current.

## 11. How to run it (the `implement-plan` swarm)

Mode: standard, one integration branch `feat/freehand-adoption` from `main`. Each step in its own worktree, its own branch `feat/freehand-<id>`, merged serially by the orchestrator after an independent verifier passes. Every brief starts with: read `AGENTS.md` and this spec's section for the phase; work only in your worktree; run only the tests named; long runs in the background with a log, tail it, report `STALE: <step>` when a log does not grow for 2 minutes; live runs use Haiku only (AWS credentials are ambient, never written to a file); one full `bun test` at a time, and only the final stage runs it.

| Id | Deps | Brief (one paragraph each) | Verifier checks |
|---|---|---|---|
| s0a | none | F0 rule and guard: add the rule to `AGENTS.md`, `tests/guards/EvidenceGate.test.ts` and `evidence-gate.json` with rows for the current prompt, `bashDescription` and notes | guard fails on an edited prompt without a row; `test:guards` green |
| s0b | none | F0 bench: `tests/golden/bench/Tasks.ts` (8 tasks, checkers), `scripts/Bench.ts` (arms A0, A1; N; models; `--max-usd`; progress lines; `STALE:`), pure parts table-tested | one dry run with a fake model reports; a real Haiku run is the owner's gate |
| s1 | none | F1 spill to file as written; update the `Bash.test.ts` marker assertion; docs line | byte-for-byte equality of the spilled file; table passes |
| s2 | none | F2 cap 3600, idiom table per `ShellKind`, Windows job test; report whether the job survives `taskkill /T` | table passes on Windows; the finding is in the report |
| s3 | none | F3 `MeterNote.ts`, `NoteName.Meter`, one table test; skip on turn one | exact-line table; no literal duplicate guard failure |
| s4 | none | F4 checklist: write the table-driven failure test first, then fix only the rows that fail; report the `on_deny` finding | every row has a test or a written finding |
| s6a | none | F6a `Snapshots.ts` with the Windows points; table tests | tests green on Windows; no leftover `git` or `fsmonitor` process |
| s6b | s6a | F6b methods, scopes, feed kind, undo, conformance, `protocol:generate`, SDK and CLI rows | schema regenerated and committed; conformance green |
| s6c | s6b | F6c Changes pane, turn chip, pure parts, `Changes.webview2.ts` | the spec runs alone; no `UI_CONTRACT` change |
| s6d | s6a, s6b | F6d `bash:inside_folder`, `writesInsideFolder`, the 30 row table, `choiceOfConfig` round trip | table passes; "risky" outside the folder still asks |
| s7 | s6c, s6d | F7 docs pages, index rows, status line, the defaults decision paragraph, `docs/APP.md:905` | `docs:check` green; every cited path exists |

Waves: [s0a, s0b, s1, s2, s3, s4, s6a] then [s6b] then [s6c, s6d] then [s7]. Final stage (orchestrator only): `bun run test:guards`, `bun run docs:check`, `bun run typecheck`, `bun run golden:fast`, the Changes WebView2 spec; the owner runs `bun run golden`. Merge rule: no step merges with a red guard; main is never left broken. Report staleness per step, as AGENTS.md asks.
