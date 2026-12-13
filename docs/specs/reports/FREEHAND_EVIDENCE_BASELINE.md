# FreeHand evidence baseline

Status: baseline recorded 2026-12-12, no benchmark yet. The texts the model reads were recorded as they stood at the start of the FreeHand adoption (`docs/specs/FREEHAND_ADOPTION_PLAN.md`, F0): the system prompt, the `bash` tool description, and the host notes (git header and render, environment, user, note names).

The rows in `tests/guards/evidence-gate.json` name this page until a text changes. The first benchmark evidence arrives with `FREEHAND_BENCH_<date>.md` (step F0, the bench); from then on a changed text names that report, or a later one, instead of this page. This page is not evidence that any text is good, only that it was the text before the work started.

Rows are added when a guarded text is added (the meter line) and are never removed.

Rows removed, 2026-12-12: the `minimal` agent file and its prompt (rows `minimal_agent`, `minimal_prompt`) were recorded for a short while and then deleted with the agent itself, which the owner removed from the adoption; a row goes only when its text goes.

Row change, 2026-12-12: the `note_names` hash moved when F3 added the `meter` note name (a name list, not a benchmarked behaviour; the meter line itself still needs its own row and benchmark).
