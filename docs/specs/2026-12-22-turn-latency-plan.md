# Turn latency: file tools up front, work moved off the critical path

Status: Built, except step m1. Step 0 (progressive turns load the file and search tools up front, `701674a2d`) and steps t1 to t5 are built, and step t6 (docs and changelog) is done; the how-it-works text is in docs/MEMORY.md, docs/AGENT_LOOP.md, docs/CONFIGURATION.md, docs/MODELS.md, docs/PLUGINS.md and docs/HOOKS.md. Step m1 is still pending, by hand (it needs the live gateway): edit the `agha-shell-files` skill and the Agha index row, write the benchmark report, add the evidence-gate rows.

## Why

One small task (change a default value, update its test, list the files) was run through native Pi and through our engine, same model (`claude-haiku-4-5` through a company gateway), same prompt, 3 runs each, every run checked for a correct result.

| Configuration | Median wall | Model calls | Notes |
|---|---|---|---|
| Pi | 9.8 to 12.4 s | 4 to 5 | 7 tool calls, 1 of them bash |
| Ours before step 0 | 27 to 30 s | 8 to 9 | every action went through `bash` |
| Ours after step 0 | 16.2 to 17.1 s | 5 to 6 | file tools used |
| Ours after step 0, `memory` and `catalogue` operations off | 9.9 s (8.3 to 9.9) | 4 | the upper bound of this plan |

Where the 16 s of the "after step 0" run went (one traced run): 2.8 s before the first model request (`catalogue.select`, a chat call on the session model), 1.4 to 2.5 s per model step, under 0.1 s per tool call, 3.2 s after the answer text (`memory.extract`, inside the turn), one wasted round trip (`grep` refused `recursive: true`: "input must NOT have additional properties"), one round trip to load a skill that says "you have `bash` but no file_read or file_write".

Cause of the 27 to 30 s: `plugin-agent/src/Host.ts:199` sets `progressive: spec.bootstrapSkill !== undefined`. The Assistant has a bootstrap skill, so only the bootstrap set (`bash`, `skills`, `list_mcps`, `load_tools`) was loaded and every other tool waited for `load_tools`. Step 0 added `FILE_TOOLS` to that set (`packages/agent/src/Turn.ts`).

How Pi differs (read from its installed source): per call it starts one process, with Git Bash on Windows (`bash.exe -c`) and a cached shell lookup; its file tools run in its own process; the model needs bash rarely. One shell start on this PC (median of 10): Windows PowerShell 5.1 with our UTF-8 prelude 583 ms, Git Bash 157 to 196 ms, `cmd` 90 ms.

## Facts (checked in the code)

- `memory.extract` runs in the `Afterwards` node of the chat graph (`default/graphs/Conversation.ts:49-62`, `default/nodes/Afterwards.ts`). With `settle: "later"` the node pushes the work into `step.deferred` and the agent returns a response whose `settle` function waits for it (`Agent.ts:925-932`, `AgentSupport.ts:64`). The session layer never sets `settle` (`sessions/src/graphs/Chat.ts`) and never calls `later.settle`. The summary checkpoint producer already runs a session operation apart from the turn (`sessions/src/services/SessionCheckpoints.ts`, pattern `runSessionOperationApart`).
- The turn's `duration_ms` and its terminal state `final_answer` include `memory.extract` (a measured run: answer text at 13.5 s, turn ended at 16.7 s).
- `catalogue.select` is `enabled: true`, `inherits: true`, endpoints rerank, decision, chat (`core/src/operations/Names.ts:186`). `CatalogCheck.skips` (`default/nodes/CatalogCheck.ts:63`) skips only when the node is off, when a selection already exists in the turn, or when nothing on demand is left. It is prepended to the graph by `checkingCatalog` (`sessions/src/graphs/Compaction.ts`), and `MemoryRecall` is prepended by `recalling`, in sequence.
- A profile may set `default_model` in `profile.yaml` (`apps/agent-harness-app/scripts/ModelSource.ts`, checked against the profile's offerings and handed to the engine as `AGENT_HARNESS_DEFAULT_AGENT_MODEL`).
- The grep tool input is a zod object with `path`, `glob`, `ignore_case`, `context_lines`, `max_results`, `output` (`tools/FileSearch.ts:159-176`); an unknown property is refused by `tools/InputCheck.ts`.
- `chooseShell` (`tools/Shell.ts`) on Windows picks `pwsh`, then `powershell.exe`, then `cmd`. `ShellKind` already has `git_bash`, and `shellArgv` already builds `bash -c` for it. `builtinTools` takes a `shell` option. The hooks on shell calls (`host/src/BuiltinHooks.ts`) receive the shell kind.
- The skill `agha-shell-files` has `when_to_use: "You have bash but no file_read or file_write tool"`. The Agha index skill maps "Read, search, or change workspace files" to it (`config/skills/agha/SKILL.md:12`). Both texts have rows in `tests/guards/evidence-gate.json` (`agha_shell_files_skill`, `agha_index_skill`): a change needs a benchmark report first.

## Rules

1. No change here edits a guarded text (system prompt, tool description, note, skill or agent instructions) in the swarm steps. The guarded text edits are step m1, with a report.
2. A change of default behavior must be behind a setting that is off, or be a pure move of work in time. The settings that change quality (`catalogue.select`) default to today's behavior.
3. Every setting has one home in `core/src/operations/Options.ts` or the plugin option schema, and is documented in `docs/CONFIGURATION.md`.
4. The answer text and the final state reach the person at the same time as before or earlier, never later.
5. A failure of work moved off the critical path never fails the turn.

## Options

| Id | Option | Result |
|---|---|---|
| O1 | Run `memory.extract` after the turn has ended | the turn ends at the answer (about 3 s earlier) |
| O2 | Make `catalogue.select` cheaper | about 2.8 s less before the first request, when enabled |
| O3 | Stop suggesting a skill whose premise is false | one round trip less, and no pull towards bash |
| O4 | `grep` and `glob` tolerate known foreign arguments | one round trip less when a model passes `recursive` |
| O5 | Prefer Git Bash on Windows when it is installed | about 0.4 s less per shell call |

### O1: facts after the turn (steps t3)

State machine of one post-turn operation (`memory.extract`), per turn:

| State | Event | Next | Note |
|---|---|---|---|
| `idle` | turn reaches `final_answer` and is saved | `pending` | the turn record and its events are final now |
| `pending` | worker takes it | `running` | runs the operation as the checkpoint producer does |
| `running` | operation returns | `stored` | facts are written; usage and cost rows are added to the turn |
| `running` | operation throws | `failed` | logged and counted in a bus event; the turn is untouched |
| `pending` or `running` | session deleted, branch dropped, host stops | `abandoned` | no facts are written; no error is shown |
| `pending` | a new turn starts on the session | `pending` | the new turn does not wait; recall may not see these facts yet |

Required: `duration_ms` and `ended_at` of the turn stop at the answer. The operation cost is still attributed to the turn. A setting `operations.memory.options.timing` (`after_turn` default, `in_turn` for today's behavior) lets a test or a person keep the old order. The planner chooses between the agent's `settle: "later"` with the host awaiting `later.settle`, and a session operation apart (as `SessionCheckpoints.ts`); it records the choice in the commit message. The UI shows no "working" state for the extraction.

### O2: cheaper catalogue select (step t4)

- New option `catalogue.select.options.skip_when_at_most` (integer, default 0 = off): the model pick is skipped when the unloaded tools and on-demand skills together number at most this value; the note then lists all of them. A turn that skips records `catalog_selected` with `skipped: "few_entries"` and no model call.
- `CatalogCheck` and `MemoryRecall` run alongside each other (the `Alongside` node) when both are enabled. The context they build must equal the sequential result: tests compare both orders.
- A profile may name a model for a background operation in `profile.yaml`: `operation_models: { "catalogue.select": "<model address>" }`, verified against the profile's offerings like `default_model`, and handed to the engine by an environment variable like `AGENT_HARNESS_DEFAULT_AGENT_MODEL`. It is the default executor of that operation when the session sets none.
- A trace record carries the duration of the pick, so the cost is visible.

### O3: hide a skill whose premise is false (step t5)

- New optional skill field `hidden_when_tools_loaded: [tool names]` (frontmatter of `SKILL.md`, parsed by `plugin-skills`, carried on `AiSkill`). `CatalogCheck.unloaded` and the skills listing leave the skill out while every named tool is loaded in the turn.
- The swarm tests it with a fixture skill. The real `agha-shell-files` frontmatter and the Agha index row are edited in step m1.

### O4: tolerant search input (step t1)

- For `grep` and `glob` only, the input check drops known foreign argument names (`recursive`, `r`, `include`, `exclude`, `type`, `n`, `i`, `files_with_matches`) instead of refusing, and the result starts with one line `ignored input: <names> (<reason>)`. An unknown name that is not on the list is still refused as today. The list lives in one place with the tool.
- The JSON schema offered to the model does not change (no description edit).

### O5: Git Bash on Windows (step t2)

- `chooseShell` on Windows picks, in order: an explicit choice (builtin row option `shell`, or `AGENT_HARNESS_SHELL`), Git Bash (`<ProgramFiles>\Git\bin\bash.exe`, the same under `ProgramFiles(x86)`, or the Git install found through `git` on PATH; never the WSL launcher in `System32`), `pwsh`, `powershell.exe`, `cmd`.
- The environment note and the bash tool description already name the shell kind: no text is edited; if the text for `git_bash` is missing or differs from what the evidence gate holds, the step stops and says so.
- The shell hooks (secret paths, protected paths) must give the same refusals under Git Bash as under PowerShell: tests per hook, by shell kind.
- The shell lookup is done once and kept (as Pi does), and checked again only when the found file is gone.

## Steps

| Step | Title | Depends on |
|---|---|---|
| t1 | O4: tolerant search input | none |
| t2 | O5: Git Bash preference, `shell` option, cached lookup, hook tests | none |
| t3 | O1: facts after the turn, state machine, setting, events, tests | none |
| t4 | O2: `skip_when_at_most`, `Alongside` for recall and catalogue, profile `operation_models`, trace duration | t3 |
| t5 | O3: `hidden_when_tools_loaded` | t4 |
| t6 | Docs (`COMPACTION.md` or `MEMORY.md`, `CONFIGURATION.md`, `AGENT_LOOP.md`, `MODELS.md` profiles, `HARNESSES.md` if it names the shell), CHANGELOG, this spec's status | t1 to t5 |
| m1 | By hand: edit `agha-shell-files` and the Agha index row, re-run the benchmark, write the report, update the gate rows | t6 merged |

## Tests

- O1: a table over the state machine rows above; one test that a failing extraction leaves the turn `final_answer`; one that `duration_ms` excludes the operation; one that deleting the session abandons it.
- O2: skip rule table (entries 0, at the limit, over it); sequential and alongside contexts are equal; the profile key is verified against offerings (accepted, unknown address refused).
- O3: a hidden skill is absent while its tools are loaded and present when one is not.
- O4: table of accepted foreign names, one refused unknown name, the notice line.
- O5: `chooseShell` table over the Windows host shapes (Git Bash present, only WSL bash, none), the explicit choice, and hook refusals by shell kind.
- The golden gate stays as green as on `dev`. No whole-suite run.

## Not now

- A persistent shell process per session (Pi starts one process per call too).
- Speculative generation before `catalogue.select` ends.
- Changing the default of `catalogue.select` to off.
- Changing what `memory.extract` extracts.

## Decisions taken

- Move work in time before removing it (O1 over switching facts off).
- Settings that change quality default to today's behavior (O2); the benchmark in step m1 decides whether to change a default.
- Guarded texts are edited with a report, by hand (rule 1), not by the swarm.
