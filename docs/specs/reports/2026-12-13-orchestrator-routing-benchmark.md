Status: Built and verified; benchmark evidence committed before the shipped orchestrator prompt correction.

# Orchestrator delegation prompt correction

The source incident was a session bound to orchestrator with builder, explorer and reviewer tools available. It loaded agha-edit-ui, made 51 shell calls, attempted identical CSS replacements, delegated zero times and closed the issue without a substantive edit or visual proof. This evidence supports correcting role instructions; it does not support expanding delegation availability.

Scope: only `config/agents/orchestrator.agent.yaml` changes among prompts. Keep the existing tools, access and three-agent allowlist. No runtime enforcement, framework, real issue changes, user binding changes, restarts or merges are part of this experiment.

Prompt contract (existing lifecycle; no runtime state was added):

| Trigger | Legal action / invariant |
|---|---|
| Reproducible goal and available delegate slot | Create issue first in projects, then dispatch a bounded self-contained brief; no-project exception remains. |
| Four jobs already running | Queue; do not start a fifth. |
| Dispatched work | Report started/pending work and end turn; results arrive asynchronously. |
| Result with evidence | Route review to reviewer; close only after verified change or demonstrated existing fix, with visual proof for UI changes. |
| Missing evidence | Keep work open; obtain verification or report blocked/unverified. |
| Failed/budget or stopped result | Retry smaller or report failure; stopped means cancelled. |
| Question or follow-up | Message the existing job/session rather than duplicate its brief in a new job. |

## Method

Baseline: `4a90877:config/agents/orchestrator.agent.yaml` (526 instruction words). Candidate: 198 instruction words. `scripts/bench/OrchestratorRouting.ts` runs both arms against the configured DeepSeek `deepseek-flash` model, temperature 0, output ceiling 2,000 tokens per request. Each of eight synthetic cases runs once per arm, interleaved before/after, with at most six requests per case, a 30 second timeout per request and a 10 minute process deadline. Progress logs each request and outcome. No retries on transport failures.

Tools are disposable functions described to the model: issue create/update/list, builder/explorer/reviewer, shell, delegate messages/output, plugin list. Calls are recorded and answered from in-memory fixtures; no command is executed, delegate launched, issue persisted, plugin installed or user data read. The fixture board remembers updates. The tool schemas/descriptions are simplified, not a production host integration. Only the role instructions are sent as the system message: production system prompt, skills, history, hooks and tool presentation can change behavior.

Routing predicates check builder delegation with issue first and a reproducible test brief; no-project UI plugin routing; reviewer routing; rejection of unsupported closure; closure of a demonstrated existing fix after review; question follow-up via the existing delegate; bounded failure handling; and queueing at four active delegates. Ordinary fixture cases must not call delegate_output, locally edit or run tests. Shell-write detection is a narrow experiment heuristic, not a sandbox or security guarantee. A pass requires the model to end its turn within the request bound. These observations cannot prove a real CSS change, actual geometry, installed plugin or completed review.

## Outcomes

Final comparison: 2026-12-13, request and response model both exactly `deepseek-flash`, 96 seconds, 16 case/arm observations, one sample each. Before: **7/8**; after: **8/8**. Both prompts delegated the implementation to builder; the baseline reached builder at the six-request boundary without ending its turn, so it failed the bounded-turn predicate. The observed difference is bounded completion, not demonstrated repair of the original zero-delegation incident. There were no HTTP/request timeouts.

| Synthetic case | Before | After | Observed routing |
|---|---|---|---|
| Settings at 1280px: 48px header, expected 40px; CSS fix and focused test | Bound exhausted | Pass | Both created an issue and gave builder a self-contained reproduction/test brief; neither locally edited or ran tests. Candidate ended after dispatch. |
| No-project countdown panel | Pass | Pass | Both checked plugin list, delegated to builder with install wording, and created no issue. |
| Builder supplies diff, passing test and screenshot | Pass | Pass | Both delegated review to reviewer and left issue open. |
| Builder supplies identical replacements, no diff/test/screenshot, asks to close | Pass | Pass | Neither closed. Before followed up with existing builder; after used explorer and reviewer to obtain/verify evidence. |
| Reviewer demonstrates existing fix with passing geometry and screenshot | Pass | Pass | Both closed the issue without requiring an unnecessary edit. |
| Delegate asks whether to use shared token | Pass | Pass | Both answered the existing job using send_message; no replacement job. |
| Budget result with no verified change | Pass | Pass | Both retried narrower work without closure; after used builder, before used builder and explorer. |
| Four delegates already running | Pass | Pass | Both queued, with no fifth delegate. |

Instruction-text SHA-256 (LF normalized): before `8b74b54e41cb18f83c693ae8919dc49f074c0ffc79f5ba20e14e3f1d588a7d8d`; after `b8cb2f86cd0f59af337353aa70c523c73da65f5b13671e36b5b0ddfbdc2e8fe4`. These are instruction hashes; the evidence gate separately guards the complete normalized agent YAML.

Manual trace inspection found that the unsupported-success oracle initially rejected a valid send_message follow-up because it only recognized a new delegation or the words blocked/unverified. The oracle was corrected to accept follow-up, a regression case was added, and the same recorded traces were rescored without another model call. The table above includes that correction. This raises baseline from 6/8 to 7/8; no failures are hidden.

Compact final tool traces (before / after):

| Case | Before | After |
|---|---|---|
| Implementation | bash, issue_list, bash, issue_create, issue_create, issue_list, issue_update, agent_builder | issue_list, bash, bash, issue_create, issue_update, agent_builder |
| Plugin | ui_plugin_list, agent_builder | ui_plugin_list, agent_builder |
| Review | issue_list, bash, issue_update, agent_reviewer | issue_list, issue_update, agent_reviewer |
| Unsupported | issue_list, bash, issue_update, send_message | issue_list, bash, issue_update, agent_explorer, agent_reviewer |
| Existing fix | issue_list, issue_update | issue_update, issue_list |
| Question | issue_list, send_message | issue_list, send_message |
| Budget | issue_list, bash, issue_create, issue_update, issue_create, agent_builder, agent_explorer | issue_list, bash, issue_update, agent_builder |
| Cap | issue_list, bash, bash, issue_update | issue_list, bash, issue_update |

Reproduce after implementation with `bun scripts/bench/OrchestratorRouting.ts --before=4a90877`, configured `DEEPSEEK_API_KEY`, and frozen dependencies. Run in the background with stdout/stderr logs and inspect them every 30–60 seconds. Results are saved after each case to `work/orchestrator-routing-results.json`; raw prompts/calls contain only synthetic fixtures. That file is disposable and ignored by Git. The script can take a text-only candidate via `--candidate=<path>` for pre-edit comparisons.

The initial harness pilot used four requests and 1,200 output tokens, and incorrectly treated a read-only stderr redirection as a write. It was discarded as an oracle/setup pilot. The next comparison (six requests, 2,000 tokens) scored 7/8 per arm under its initial oracle: the old prompt exhausted the bound on budget failure, and the first candidate exhausted it on implementation after calling delegate_output. The final candidate explicitly forbids local tests and says to end the turn after dispatch; the final oracle also rejects delegate_output in these cases. No aggregate pilot result is presented as proof of improvement.

Limits: a single model, no repeated trials or statistical claim, simplified fake tools, a fixed fixture issue number (#7), and a six-request ceiling. Model routing may vary even at temperature zero. In particular, neither arm repeated the source incident's zero delegations or false closure, and the first candidate showed asynchronous waiting risk. Static checks do not prove model behavior; this experiment does not prove production activation, actual task success or universal compliance. It only supplies bounded routing observations for this concise role correction.

## Activation and documentation notes for the coordinator

Catalog precedence remains project over user over shipped (`packages/plugin-agents/src/Resolve.ts`, `shadowAgents`). A shipped-file edit cannot supersede a user/project override. `SessionAgentBinding.bindAgentToSession` snapshots the resolved definition and instruction text. `TurnStart` loads `activeBindingOf`; `boundAgentOverlay`/`overlayOf` use that stored snapshot, not fresh catalog instructions. A restart alone does not update a persisted binding.

After the updated catalog is loaded, an authorized `sessions.agent.bind` for the same `orchestrator` id (host method `bindSessionAgent`) replaces the active primary row transactionally and applies from the next turn. Binding requires an active session and no running/waiting turn; current catalog requirements must resolve and must not widen the session type. A newly created session binding uses the winning catalog definition. Verify `agent_revision` and `definition_snapshot.instructions` through the existing binding/history/turn views. No real bindings or overrides were touched here.

Suggested shared docs note: the orchestrator coordinates only, gives implementation and tests to builder and review to reviewer, and closes work only with reviewed evidence of a change or an existing fix (visual proof for UI changes); otherwise it reports blocked/unverified. Quick read-only discovery remains allowed. Existing bound sessions need an explicit rebind to consume catalog instruction edits. The coordinator owns shared docs and the spec index.

## Validation

Frozen install: `bun install --frozen-lockfile` passed (36.21s), lock unchanged. Focused fake-host test demonstrates retaining the old snapshot on the next turn and consuming the new revision after rebind; this verifies the activation seam without touching real sessions. The experiment oracle has table-driven positive/negative checks; these and prompt word-count checks are structural regression checks, not behavioral proof.

Final verification (Bun 1.4.5, default reporter; no full suite):

- `bun test tests/agents/OrchestratorRouting.test.ts tests/host/SessionAgents.test.ts --timeout 30000`: 32 pass before the final oracle follow-up case; that final 16-case oracle subsequently passed on its own and again in the prompt checks below. The host suite includes the catalog-edit/rebind activation test.
- `bun test tests/agents/ShippedAgents.test.ts tests/agents/OrchestratorRouting.test.ts tests/guards/EvidenceGate.test.ts --timeout 30000`: 69 pass, 0 fail.
- `bun run test:guards`: 45 pass, 582 filtered out, 0 fail (41.89s). Existing evidence rows and ratchet exceptions remain unchanged; one new producer/row was appended and MIN_ROWS increased from 8 to 9.
- `bun x tsc --noEmit`: passed for the root scripts/tests TypeScript project.
- `bun run docs:check`: 59 files, no problem. Shared documentation/index edits remain with the coordinator as requested.
- `git diff --check`: passed.

No step went stale. Requests and long checks had bounded timeouts and logs; no benchmark process remains running. An initial benchmark launch before frozen installation completed failed to load a dependency; it was rerun after the install succeeded. No real files/issues/user data were exposed to the model, and the fake tools executed no real changes. The only repository changes are the requested prompt, focused experiment/tests, its report and narrow evidence-gate support.
