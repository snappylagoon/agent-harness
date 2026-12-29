Status: measured 2026-12-28, live on Claude Haiku 5.5 (Bedrock, AWS profile `apex-dev`), declared 16k window.

# Compaction quality: lost facts, token counts, repeated summaries

Changed model-facing text: `op_summarize` (v5 to v6, also used by `summaries.session`), its update rule, and `op_turn_summary` (v4 to v5).

## Result

`bun run test:compaction-live`, the whole suite:

| Mode | Before (85d52d9e6) | After |
|---|---|---|
| `window` | 101 pass, 13 fail | 113 pass, 1 fail |
| `every_tokens` | 111 pass, 3 fail (first live run of this mode) | 114 pass, 0 fail |
| `--offline` | 113 pass, 1 fail | 114 pass, 0 fail |

Compaction calls in `tool_loop`: 7 before and 3 after (`window`), 13 before and 4 after (`every_tokens`).
About $0.16 for one full run of a mode. Each mode ran once on the final code: one run, so a single failure can come and go.

The live test changed too, so the counts are not from an identical test:

- "no content is summarized twice" counted provider calls. It now checks that no message id is in two different turn summary requests.
- `failed_summary` uses larger records, and fails only the summaries of turns that hold no code.
- The delegate task asks for each code **with its project name**, and the researcher is told to make one tool call in each reply.

## Causes and changes

Each cause was read in the request and reply of the calls (`--dump=<folder>`).

| Seen | Cause | Change |
|---|---|---|
| "the code itself is not recorded here", with the code in the call's input | The prompts said to write "output not available" next to a cut tool result. Haiku applied it to the shown part too | The prompts say: copy the values of the shown part, never guess the rest |
| A later block lost both codes that the earlier block held | No newer turn mentioned them | The update rule says to copy the values, mentioned again or not |
| The delegate read records again and again (60 calls, the cap) | The block listed cut results as "unverified", to be read again | A cut is no failure; work recorded as done stays done |
| Facts past 2,000 characters of a result | Every summary call read 2,000 characters of each result | `summaries.turn` reads up to 16,000, all results within the model's input limit |
| `many_turns`: 8 long turns by size, 0 turn summaries, codes lost | The local count was far under Haiku's: 2.6 to 2.8 times on the records, 1.6 to 1.9 on prose | The token factor from provider usage (`aiAgentContextTokenFactor`) |
| The same steps in two turn summary calls | A memory without a source message failed the reply twice, so the good summary was thrown away | The last reply loses that memory only |
| `tool_loop` counted more calls than summaries | Corrections inside one operation (summary too long, memory without a source). No span repeated | The check; an update's size target now includes the stored summary |
| Compaction needed 2 calls | The output cap came from the aim (1,016 tokens), and replies reached it | The cap comes from the block size |
| The request appeared up to 8 times in one block call | The kept request was added again in each pass | Kept messages are unique, never the running request, at most a third of the block |

## Not solved

- The `window` failure: the delegate made all 10 reads in one parallel step. That step is the newest item, so nothing is old: older results are cut and no block is made. Haiku does this despite the instruction, in some runs.
- A failed turn summary still leaves the block with the first and last message of the turn (as the plan says). A value that was only in a tool result of that turn is then gone.
- A short turn (under `long_turn_tokens`) gives the block its first and last message only. Its tool results reach a later turn only through memories.
- The token factor is one number for all content. Prose is under it (1.6 to 1.9) and word lists are over prose (2.6 to 2.8), so it can compact earlier than needed.
- In `every_tokens` 8,000 with a 16k window, one record is about 2,900 tokens, so a tool loop compacts nearly at each step: two extra calls per step.
