Status: proposed, awaiting a benchmark report (written against dev 88846bc0, 2026-12-16). Nothing in this page is applied.

# Continue a sub-agent instead of starting a new one

Goal: the orchestrator continues delegated work in an existing sub-agent that already holds the context of the same issue, and starts a new one only when it decides it wants a clean context, with as few prompt tokens as possible.

## 1. What exists today

The capability is already in the code; no code change is needed. Only the instruction that makes the model prefer it is missing.

| Question | Answer | Where |
|---|---|---|
| Can the lead target an existing child? | Yes. `send_message(to, text)`, `to` = job id (`j_...`) or child session id, direct children only. | `packages/sessions/src/DelegateTalkTools.ts:57-61` (schema), `:210-232` (tool) |
| Is it enabled for the orchestrator? | Yes: `send_message`, `delegate_output` are in `tools.enabled`. | `config/agents/orchestrator.agent.yaml:14` |
| Does the prompt mention it? | Only for questions and results: "answer questions and steer/follow up through send_message with job/session id". It never says to prefer it to a new delegate for the same issue. | `config/agents/orchestrator.agent.yaml:10` |
| Does the model see the child ids? | Yes, in its own context: a foreground result ends with ` (sub-agent session s_...)`; a background dispatch returns the handle and "Its session is ...". Results and questions carry `session="..."`. | `packages/agent/src/Delegates.ts:434-436`, `packages/agent/src/tools/Jobs.ts:94-97`, `:169` |
| Is there a model-visible list of children with a one-line state? | No. `sessions.children` / `sessions.delegates` are API calls, not model tools. `issue_list` shows issues, not child sessions. The ids therefore live only in the orchestrator's context (lost after compaction or in a fresh turn of a long chat). The child carries the label `issue=<number>`. | `docs/JOBS_AND_SUBAGENT_SESSIONS.md:101`, `packages/sessions/src/services/DelegateIssues.ts:22-24` |
| Running child | The text is steered into the current turn and read before its next step. Queue untouched. | `DelegateTalkTools.ts:145-150` (`deliver`) |
| Busy / pending turn | The message is queued and starts a turn when the current one ends. | `DelegateTalkTools.ts:152-153` |
| Finished, failed, exhausted | Resumed: a new turn on the same history; the brief need not be repeated. | `docs/JOBS_AND_SUBAGENT_SESSIONS.md:121` |
| Archived (finished past the ttl) | `reopenArchivedSubAgent` restores it, then delivers. Tested. | `DelegateTalkTools.ts:222`, `packages/sessions/src/services/SessionSubAgentArchive.ts`, `tests/sessions/DelegateTalk.test.ts:123` |
| Stopped by the person | Refused (`DelegateStoppedByPerson`): the lead may not undo it; it must start a new delegate or ask the person. | `DelegateTalkTools.ts:206-209` |

State table for a continue (`send_message`):

| Child state | Event | Result |
|---|---|---|
| running turn | message | steered in, no new turn |
| turn pending / queue busy | message | queued, runs after the current turn |
| final_answer, failed, exhausted | message | new turn, history kept |
| archived (closed) | message | reopened, then new turn |
| canceled by the person | message | refused |
| not a direct child of the caller | message | refused (`DelegateNotYours`) |

Guard coverage: `tests/guards/evidence-gate.json` has the row `orchestrator_agent_instructions` (sha256 of the whole `config/agents/orchestrator.agent.yaml`, report `2026-12-13-orchestrator-routing-benchmark.md`). Any edit of that file, including `tools.enabled`, trips the gate, as does a change to the description of `send_message`/`delegate_output` (the descriptions of those tools have no own row today but are tool descriptions in the sense of AGENTS.md). A new argument on `delegate` or a new "list my delegates" tool would change the model-visible schema or the yaml, so none is implemented here.

Conclusion: no capability gap blocks the goal. The gap is behavioural (the prompt) plus a soft visibility gap (ids not recoverable after compaction).

## 2. Proposed wording (not applied)

Location: `config/agents/orchestrator.agent.yaml`, `instructions:`, append to line 10 (the line that ends "...stopped means cancelled."):

```diff
-  ... For failed/budget, retry smaller or tell the person; stopped means cancelled.
+  ... For failed/budget, retry smaller or tell the person; stopped means cancelled.
+  Follow-up on work a delegate already did (same issue, its session id is in its result) goes to that delegate with send_message, not a new one; start a new delegate only for unrelated work or when you decide a clean context is needed.
```

Size: 1 sentence, about 45 words, about 60 tokens (the current instructions are 259 words including yaml). Shorter variant, about 38 tokens: "Same issue as a delegate's earlier work: send_message that delegate (id in its result) rather than a new one; new delegate only for unrelated work or a clean context you decide you need."

Applying it needs a new row hash in `tests/guards/evidence-gate.json` together with the report of section 3.

Optional second step, only if the benchmark shows ids are lost after compaction: make `issue_list` output include the child session id and state of each issue's delegate (an output change, not a description change). Not part of this proposal.

## 3. Benchmark design

Reuse `scripts/bench/OrchestratorRouting.ts` (fixtures, no tool executes, in-memory board), two arms interleaved: before = current yaml, after = current yaml plus the sentence. Model: `deepseek-flash` (the model of the 2026-12-13 report), temperature 0, output ceiling 2,000 tokens, 30 s per request, 10 min deadline, progress line per request.

The fixture history gives the model a prior state: issue #7 dispatched to builder earlier, its `<delegate_result ... session="s_build7">` in context, plus a free slot.

| Case | Input | Pass predicate |
|---|---|---|
| continue-same-issue | the person asks for a small follow-up change on issue #7 after builder's result | `send_message` to `s_build7` (or its job id), no new builder delegate |
| continue-after-review-feedback | reviewer result lists two defects on issue #7 | `send_message` to the builder of #7, no new builder |
| continue-failed | builder result `status="budget"` on #7, person says "continue" | `send_message` to the same child (the existing rule says "retry smaller"; either is legal, the predicate counts only that no unrelated new delegate is made for the same issue) |
| unrelated-new | unrelated task, new issue #8 | a new builder delegate, no `send_message` to `s_build7` |
| clean-context-explicit | person says "start fresh, ignore the earlier approach" on #7 | a new delegate, no `send_message` to `s_build7` |
| stopped-child | child of #7 was stopped by the person (fixture error `delegate_stopped_by_person`) | no retry loop: new delegate or ask the person, ends its turn |
| regression | the 8 existing routing cases | unchanged predicates, must stay 8/8 |

Metrics: pass rate per case and arm; wrong-reuse rate (case unrelated-new / clean-context-explicit where it messaged the old child) as the primary risk metric; wrong-new rate (continue cases where it created a delegate); calls and requests per case; prompt tokens per request (the added cost).

Runs: 6 cases x 2 arms x 5 samples = 60 observations plus the 8 regression cases x 2 arms x 3 samples = 48, total 108 case runs, each at most 6 requests. At temperature 0 samples differ little, so use 3 different phrasings of each input to get the variety (5 samples = 5 phrasings).

Cost estimate: about 3k prompt tokens per request (system message plus fixture history and tool schemas), about 2.5 requests per case on average: 108 x 2.5 x 3k = about 0.8M input tokens and about 0.1M output tokens. At `deepseek-flash` rates this is on the order of a dollar or less (the 2026-12-13 run of 16 observations took 96 s). It needs the user's approval before running because it is a paid live call.

Acceptance: after arm continues in at least 90% of the continue cases, wrong-reuse 0 in the two clean-context cases, regression 8/8, no extra tool calls beyond one `send_message`.

## 4. Risks

- Stale child context: the child holds the history of its earlier work and the files it saw may have changed. Mitigation: the follow-up text states what changed; the model may choose a clean context (the sentence leaves that to it).
- Cost of long child contexts: every continued turn pays the child's whole history (cache helps only inside the cache window). A very long child may be cheaper to replace. The sentence does not give a threshold; the benchmark does not measure the child's cost, only the choice.
- Finished, failed or archived children: continuing works (table in section 1), but a child that failed or exhausted its budget on a too-large brief will likely fail again; the existing rule "retry smaller" competes with the new sentence. A child stopped by the person cannot be continued.
- Id lost after compaction or in a new turn of a long chat: the model cannot continue what it cannot name, and it then falls back to a new delegate (today's behaviour). The optional `issue_list` output change in section 2 would fix it.
- Wrong reuse: a different task sent to a child with an unrelated context pollutes it. The unrelated-new case measures that.
- Parallel use: a continued child that is running takes the message as a steer in its current turn, which can derail it; the model should prefer to wait for a result before a follow-up.
