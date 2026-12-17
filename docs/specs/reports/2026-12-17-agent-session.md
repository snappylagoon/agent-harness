# agent_session: inspect any session

Status: Built (steps a1 to a4); live proof and two fixes after it: see the Live proof sections. No benchmark was run for the instructions change, only a tool name changed.

## Context

The tool `agent_output` (earlier `delegate_output`) returned one line while a delegate worked, and only the final message when it was done. It worked for the caller's own delegates only. An orchestrator asked "how is the builder doing?" could not answer. Plan: [2026-12-17-agent-session-plan.md](../2026-12-17-agent-session-plan.md).

## What changed

Two fixes after the first live proof (details in "Live proof"):

- `last` counts the messages that show a line, not the stored rows. One predicate, `agentSessionLineOf(message, detail)` in `AgentSessionRender.ts`, says whether a message shows a line (no system message, and none without text, file or tool call: a `step` row, a tool-role result row, an extension row). The reader (`AgentSessionRead.ts`: the window, `hasOlder`, `olderCursor`) and the renderer both call it. The rows between shown messages (tool results) stay in the window, so at `full` a result still pairs with its call. The cursor is still `m:<depth>.<sequence>`; it now names the oldest shown message.
- The tool description and the schema texts of `detail` and `last` in `DelegateTalkTools.ts` now name `messages` first (default: what it said and the tools it called, to say what a session is doing or how far it is) and say that `status` is only the state, to check if a session still runs. The level names and the default did not change. The orchestrator instructions and the agent files did not change.

- The tool `agent_session` replaces `agent_output`. `AGENT_SESSION` replaces `DELEGATE_OUTPUT` in `packages/core/src/DelegateTalk.ts`. `agent_message` and `agent_ask_parent` keep their names.
- It reads any session the person may view, by session id or job id, with the access check of the `session` tool (`view`, then the host tenant). A missing, hidden or foreign-tenant session gives the same `session_not_found`. It needs no approval.
- Arguments: `target`, `detail` (`status`, `messages`, `full`), `last` (10, at most 50), `before` (cursor), `wait` (seconds, at most 600).
- The result is the `<agent_session>` block with the state (`working`, `idle`, `done`, `failed`, `stopped`), derived by `agentSessionStateOf` and never stored. A finished session adds its result.
- Never shown: reasoning, embedding and cache_point parts, file bytes, system messages. Every text is scrubbed, its tag-like markup escaped, and capped (1,200 characters per message, 400 per tool input or output, 16,000 for the block).
- Code: `AgentSessionState.ts`, `AgentSessionRender.ts`, `AgentSessionRead.ts` and `DelegateTalkTools.ts` in `packages/sessions/src`, with tests in `tests/sessions`. The shipped configs, the routing benchmark script and the agent tests use the new name.
- Docs: how it works is in `docs/JOBS_AND_SUBAGENT_SESSIONS.md` ("Looking at a session"); the name is in `docs/TOOL_GROUPS.md` and `docs/AGENTS.md`; `CHANGELOG.md` has the entry.

## Gated texts that changed

- The row `orchestrator_agent_instructions` in `tests/guards/evidence-gate.json` has a new hash and names this report. The text changed in two places only: `agent_output` is `agent_session` (in the instructions and in `tools.enabled`). No rule or word budget changed.
- The tool description of `agent_session` has no row in the gate, so no hash changed.

## What did not change

- The system prompt, the other agent instructions and the other tool descriptions.
- `agent_message` and `agent_ask_parent`: arguments, results and descriptions.
- The wire: no error code was added; the tool uses the codes the `session` tool uses.
- The glossary.

## Not measured

- No benchmark of the orchestrator routing was run after the rename.
- How well a model picks `detail`, `last` or `wait` was not measured.
- Whether the three-line caps are enough for a long tool output was not measured; the `full` level cuts each input and output at 400 characters.

## Live proof

Date: 2026-12-17. Script: `bun run test:agent-session-live` (`scripts/AgentSessionLive.ts`). Model: `bedrock-eu:eu.anthropic.claude-haiku-5-5` (profile `pc-aws-sso`, AWS profile `apex-dev`). Final run log: `work/agent-session-live/run3.log` in the worktree (two earlier runs, `run1.log` and `run2.log`, differ only in script fixes described below).

How it ran. The script starts its own host from the sources (`apps/agent-harness-api/src/Sidecar.ts`, plugins file `config/plugins.desktop.yaml`, the shipped `orchestrator` and `builder` agents), on a free port and a temp data folder. It writes `bypass_permissions` to the session type `chat` of that temp database only, so no approval prompt blocks any agent. It reads every fact from the host's SQLite file, opened read only. It stops the host by pid and deletes the temp folder. The compiled sidecar was not built or run (not measured).

Scenario. An orchestrator session is asked to start a builder to create three files, each followed by `sleep 15 && echo tick-done`. Then the same session is asked, with no tool name: "How is the builder doing right now?"

Facts of the final run (PASS, FAIL or SKIP, as printed):

| Step | Fact | Result |
|---|---|---|
| 1 | The builder session exists and `parent_session_id` is the orchestrator session | PASS |
| 1 | The builder is working (turn `running`) at 20 s | PASS |
| 2 | `agent_session` was called with no tool name in the message | PASS |
| 2 | The tool result shows `state="working"` | PASS |
| 2 | No reasoning of the builder appears in the result | PASS, weak (see below) |
| 2 | The answer names a file or a tool that is really in the builder's messages | FAIL |
| 2c | (tool named) `agent_session` called with `detail` messages; result shows `state="working"` | PASS |
| 2c | The messages-level result has tool names and no tool input or output text (0 of 8 strings leaked) | PASS |
| 2c | The answer names `write_file` and `bash`, both really in the builder's messages | PASS |
| 3 | A call at `detail` `full` has `write_file in:`, `bash in: ... sleep 15` and the `out:` lines | PASS |
| 4 | The model called `agent_session` after the builder finished | SKIP (it did not call it) |
| 4c | (tool named) a finished builder gives `state="done"` with a `<result>` block | PASS |
| 5 | No approval ask row exists for the run | PASS |
| 6 | Direct, no model: a second session of the same person is readable (`state="done"`, its text shown) | PASS |
| 6 | Direct: an id that does not exist gives `session_not_found` | PASS |
| 6 | Direct: a session of another person gives the same `session_not_found` | PASS |

23 facts, 1 failed, 2 skipped, 2 findings.

What the model did (findings, not hidden).
- For "How is the builder doing right now?" it called `agent_session` unprompted, but chose `detail` `status` (no `last`, no `wait`) in all three runs. The result then holds the state only, so the answer said "still working" and named no file or tool. That is the one FAIL. The orchestrator instruction says "Never poll; agent_session with wait only if indispensable", which may push it to the cheapest level. Not tested: whether another wording of the tool description or the instruction changes this (both are evidence-gated).
- For "Use agent_session with detail messages to show me what the builder has said and which tools it has called so far." it called `detail` `messages`; for "Show me exactly which commands it ran." it chose `detail` `full`, `last` 50, by itself, and its answer listed the real commands (`write_file` alpha.txt, `sleep 15 && echo tick-done` that failed on `&&` in PowerShell 5, then `sleep 15; echo tick-done`).
- For "Has the builder finished? What did it report?" it did not call the tool: the result of the job had already been delivered to it as a `<delegate_result>`. For "Use agent_session to check on the builder." it called `status` and the result had `state="done"` and the `<result>` block.

The reading bug found in run 3 (`last` counted raw rows: 17 stored messages, 4 shown, default `last` showed 2) is fixed, see "What changed" and the runs below.

Numbers (run 3; run 1 and 2 are within a few seconds and a few cents of these).
- Time: builder had a tool call at 20 s; the progress question took 20 s to 25 s (5 s) and the builder was still `running` after it; the builder finished at 76 s; the whole live run took 90 s.
- Tokens, from `session_message_usage`: orchestrator 26 model calls, input 35,359, output 6,239, cache read 148,854, 0.0102 USD; builder 7 calls, input 16, output 1,400, cache read 89,079, 0.0025 USD.

What was not measured.
- The reasoning fact is weak: the builder stored one reasoning part with empty text and a 1,440 character signature (the provider gives no text). The script compared the signature and found no leak, but no reasoning text could be compared.
- The wait path of `agent_session` (`wait` greater than 0): the model never chose it.
- Only one model, one task, three runs; no statistics on how often the model picks `status`.
- The compiled sidecar and the real desktop app were not used; the host ran from the sources.
- A secret in a tool output (scrub) was not tried with the live model.
- Every `PASS` on the messages-level fact excludes strings that also stand in a text message (the brief); unique tool outputs (`wrote 16 characters`, the PowerShell error, `[exit 0 in 15.5 s]`) are the real test of it.

## Live proof after the two fixes

Date: 2026-12-17. Same script, same model, same scenario. Logs: `work/agent-session-live/run4.log`, `run5.log`, `run6.log` (the `work/` folder is not tracked).

The question "How is the builder doing right now?" had no tool name. What the model chose, unprompted:

| Run | detail | last | Facts | Answer |
|---|---|---|---|---|
| 4 | messages | 5 | 18 facts, 0 failed, 1 skipped | "still working, on its first file" |
| 5 | messages | 5 | 18 facts, 1 failed, 1 skipped | still working, one file created, the `&&` failure in Windows PowerShell 5 named |
| 6 | messages | 10 | 18 facts, 1 failed, 1 skipped | the same, and it said it had not told the builder to change course |

Before the fix the model chose `status` in 3 of 3 runs; after it, `messages` in 3 of 3 runs. The orchestrator instructions did not change, so the tool text alone moved the choice. The alternative (a `status` call that also returns the last line) was not needed and was not built.

The one FAIL in runs 5 and 6 is the script's check "the answer names a file or a tool that is really in the builder's messages". It looks for a file or tool name in the answer text. The two answers say "at least one file" and describe the real `&&` error from the builder's messages, but name no file, so the check failed. The model read the messages. The check is a literal match and was not changed.

Other facts: in run 4 the model also called `full` (`last` 10) on its own for a second question, and the result had the tool input and output lines. The default `last` (5 or 10) showed 3 to 4 lines of a working builder (run 4: `showing="3"`, run 5: `showing="4"`), not a cut at the first write. Step 4 (the model reads a finished builder through the tool) was SKIP in all three runs: the result was already delivered to it.

Cost (run 4, 5, 6): orchestrator 22 model calls each, 0.0091, 0.0095 and 0.0082 USD; builder 5, 9 and 7 calls, 0.0020, 0.0027 and 0.0024 USD. The progress question took 8 s, 9 s and 10 s. Each run took 84 s to 97 s.

Still not measured: more than three runs and one model; whether the model picks `status` after a wording the user gives; the `wait` path; the compiled sidecar; a long transcript above 50 shown messages in a live run (the unit test covers paging).

## Review findings fixed

Date: 2026-12-17. An independent review found five defects. Each has a test that failed on the code before the fix (run first, 12 failures) and passes after (109 tests in the four scoped files pass).

| # | Finding | Fix | Test |
|---|---|---|---|
| 1 | `status` showed the `<result>` of a finished session | the renderer leaves the result out at `status` | `AgentSessionRender.test.ts`: a finished session at each detail |
| 2 | The 16,000 cap did not count the header, notice, older line and result; `next_before` skipped the dropped messages; a huge newest block could leave an empty window | the cap counts everything; each message has its own cursor and `next_before` is the cursor of the oldest shown; the newest block is cut to fit | Render: the cap with the result, the cursor of the oldest shown, the huge newest block. Read: 45 messages of 1,200 characters at `last=30`, paged with `next_before` to every message once, each block within the cap |
| 3 | A job id of a session the caller may not view named the child session | every refusal is `no session <target>` with the typed target | `AgentSessionRead.test.ts`: another person and another tenant, with a job id |
| 4 | (a) `jobOfChild` comment; (b) `last` 0 passed but the text said 1 to 50; (c) a newline in a child text could forge a `#9.9` line | (a) first of `listBySession` is the newest (it returns newest first), so the code stays and a test pins it; (b) the reader is strict at 1..50 (`status` ignores `last`); (c) continuation lines are indented | Read: newest job; `last` 0, 51 and 1.5; Render: forged line in a message and in a tool output |
| 5 | Missing tests | a wait that fails mid-poll, an aborted call; the wait loop ignored the abort signal and kept polling until the wait ended: it now stops | `DelegateTalk.test.ts`: the mid-poll error (passed before the fix: no defect), the aborted call (failed before) |
