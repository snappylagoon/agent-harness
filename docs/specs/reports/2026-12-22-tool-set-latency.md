Status: Measured on one task, one model, 3 runs per configuration (2026-12-22). Basis of the `hidden_when_tools_loaded` field on the `agha-shell-files` skill. Not a quality benchmark: it measures time and tool use, and checks that each run's result is correct.

# Tool set and turn latency

## Question

The Assistant agent finished a small file task in 27 to 30 s, and native Pi in 10 to 12 s. Why, and what does it take to close the gap?

## Setup

- Task: change the default of one function from 30 to 45, update the one test that asserts it, change nothing else, reply with the files changed. A small project of 25 files, with look-alike values (`30`) in other files that must stay unchanged.
- Model: `claude-haiku-4-5`, through an internal gateway, the same for every run. Thinking off for Pi.
- Pi: native CLI, its own tools and prompt, default tool set.
- Ours: the engine from `apps/agent-harness-api/src/Sidecar.ts` with a temporary data folder, the Assistant agent, permission mode `bypass_permissions`, the session title operation off.
- A run counts as correct when the function default and its test say 45, no other file changed, and the reply names both files. All runs below were correct.
- The benchmark script is kept on the machine that has gateway access (it is not in the repository).

## Findings and fixes, in order

| Step | Change | Median wall |
|---|---|---|
| Baseline | Assistant with a bootstrap skill: only `bash`, `skills`, `list_mcps`, `load_tools` loaded; every other tool needed `load_tools` | 27 to 30 s (Pi 9.8 s) |
| 1 | `FILE_TOOLS` loaded up front in progressive turns (`701674a2d`) | 16.2 to 17.1 s |
| 2 | `memory.extract` after the turn ends (O1) | the wall time gets 3 s closer to the answer time: 0.5 to 1 s apart |
| 3 | `agha-shell-files` hidden while `file_read` and `file_write` are loaded (this report) | 16.0 s (13.3 to 16.1) |
| Reference | `memory` and `catalogue` operations off | 11.8 s (9.8 to 12.3) |
| Reference | Pi | 12.6 s (11.8 to 14.0) |

Before step 3, with the catalogue pick on, the pick chose `agha-shell-files` in every run and the model loaded it with `skills`. That skill says "You have `bash` but no file_read or file_write tool". The model then used `bash` for all six actions in 5 of 6 runs (22.1 s median, 19.3 s with `skip_when_at_most`). With the skill hidden while both file tools are loaded: `file_read` and `file_write` were used in 6 of 6 runs, with no `skills` call.

## What is left

- The catalogue pick costs 0.4 s warm and about 3 s cold (first request after start); its saving is inside the noise of 3 runs.
- Runs with the file tools still read the two files in separate steps (4 reads in some runs, 2 in others); Pi reads them in parallel in one step more often.
- A model that has the shell dialect right makes bash fast: Git Bash starts in about 0.16 to 0.2 s, Windows PowerShell with the UTF-8 prelude in 0.58 s on the measured PC.

## Limits

One task, one model, 3 runs: the spread inside a configuration (for example 13.3 to 16.1 s) is as large as some differences between configurations. Treat the ranking Pi, quiet, new, baseline as solid and the ordering inside 12 to 17 s as not proven.
