# agent_session: inspect any session

Status: Built (steps a1 to a4); live proof: see its section. No benchmark was run for the instructions change, only a tool name changed.

## Context

The tool `agent_output` (earlier `delegate_output`) returned one line while a delegate worked, and only the final message when it was done. It worked for the caller's own delegates only. An orchestrator asked "how is the builder doing?" could not answer. Plan: [2026-12-17-agent-session-plan.md](../2026-12-17-agent-session-plan.md).

## What changed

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

A bug in the reading code, with evidence (not fixed here). `last` counts stored messages, including the `step`, `tool` and extension messages that the block never shows. The builder had 17 stored messages and 4 shown ones. In run 3 the model called `messages` with the default `last` (10) and got `showing="2" truncated="true"`: only `#1.8` and `#1.14`, so the first file write was cut. With `last` 50 the same session showed 4. The cause is in `packages/sessions/src/AgentSessionRead.ts` (`collected.length <= want` counts raw rows). Impact: a default call sees about the last two assistant messages of a busy session. Suggested fix: count only the rows that the renderer shows (user and assistant roles) and keep the tool-result rows of the shown assistant messages. No test or fix was added.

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
