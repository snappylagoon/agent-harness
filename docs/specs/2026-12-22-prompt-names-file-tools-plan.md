# The system prompt names the file tools

Status: Plan. Not built. Built by hand, not by a swarm: it needs a model gateway that only the owner's machine has, and the evidence gate needs a benchmark report.

## Why

Session `c2d60921` (agent `assistant`, one turn, 27 tool calls) used `bash` 21 times, `file_write` 5 times, `skills` once, and `file_read`, `grep` and `glob` never. The file tools were offered (`file_write` was used). The model chose `cat` and `git grep` anyway.

The cause is the system prompt, `config/system_prompt.md` (about 755 tokens):

- "Look before you change. List or read first (`ls`, `cat`, `rg`)."
- "Your tool is a shell (`bash`)".
- "Move or rename with the shell's own move, not copy and delete."

It never names `file_read`, `file_write`, `move_file`, `grep` or `glob`. The agent instructions say only "Start with the Agha index".

Two costs are visible in that session:

- One `bash` result held about 56k tokens: `cat` of whole files. `file_read` can return a line range.
- `rg` is not installed in Git Bash on the machine. A call `git status && rg ...` failed with exit 127. The prompt tells the model to use `rg`.

The earlier benchmark (`docs/specs/reports/2026-12-22-tool-set-latency.md`) measured one small task. On that task the file tools were used once the shell skill was hidden. It did not test a task that needs several reads and a search, which is what the failing session did.

## Facts to check first

- Which file tools exist and what each does: `FILE_TOOLS` in `packages/agent/src/tools/BuiltinNames.ts`. Is there a tool that changes part of a file? The prompt says "change part of a file, do not rewrite it", but only `file_write` is known to exist.
- Every place that repeats the shell-first wording: `config/system_prompt.md`, the `bashDescription`, `config/skills/agha/SKILL.md`, the agent files in `config/agents/`.
- The text tests that assert the old wording.

## What changes

| Text | Change |
|---|---|
| `config/system_prompt.md`, "How you work" | Name the tools by job: read with `file_read`, search with `grep` and `glob`, write with `file_write`, move with `move_file`. Say `bash` is for git, builds, tests and everything else. Remove `cat` and `rg` from the list. Keep it short: the prompt may not grow by more than about 60 tokens. |
| `bashDescription` | One sentence: not for reading or searching files, use the file tools. Only if step p2 shows the prompt alone is not enough. |

Each guarded text needs a benchmark report in `docs/specs/reports/` and an updated hash row in `tests/guards/evidence-gate.json` (AGENTS.md, "Evidence gate").

## Steps

| Step | What | Done when |
|---|---|---|
| p1 | A second benchmark task in the local bench script: a fixture project where the change needs a search and 3 to 5 file reads. Run the current prompt, 5 runs, two models. Record the share of file operations done by the file tools, the wall time, the tokens in the tool results, and whether the result is correct. | A table of the baseline in the report draft. |
| p2 | Edit the prompt text. Run the same task and the same runs. | The file-tool share is higher; every run is still correct; wall time and tokens in tool results do not rise. |
| p3 | If p2 is not enough: edit `bashDescription` and measure again. | As p2, or the step is dropped and the report says why. |
| p4 | Write the report `docs/specs/reports/<date>-prompt-file-tools.md` (generic wording: no company or gateway names). Update the gate rows. Add the report to `docs/specs/README.md`. | `bun test tests/guards/EvidenceGate.test.ts` and `bun scripts/CheckDocs.ts` pass. |

## Acceptance

- On the new task, with two models, the file tools do at least 70% of the reads and searches (today: about 0%).
- No run is incorrect. Median wall time does not rise.
- The tests that assert the prompt text are updated in the same commit.
- A session started after the change shows, in the Inspect tab (see `2026-12-22-session-inspector-plan.md`), the new text in the stored prompt.

## Out of scope

- Hiding or removing `bash`.
- Changing the skills index (`agha`). If the benchmark shows the index pulls the model to the shell, that is a follow-up with its own report.
