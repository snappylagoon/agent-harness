Status: measured genuine visible in-app DeepSeek flow; partial behaviors passed, full acceptance failed because explicit navigation was omitted. Baseline recorded before the task-only wording correction; no new model calls for this report.

# Visible DeepSeek v1 acceptance baseline

The sole retained app owner ran the authorized bounded attempt at source `ba8bdb848fbeb650c15a5fe02809e995fe64b4af`, using the actual same-Host registered product tools, visible Wry/WebView2 pane and normal session tool authority. Existing configured model `deepseek:deepseek-flash`, provider `deepseek`, actual wire ID `deepseek-flash` was used for all 19 provider calls. No fake executor, manual browser-call script or source execution substituted for model actions. The reviewed Rust outer alone resolved the existing secret reference; credential values are absent from this report.

Evidence is retained under the task-owned `self-edit-supervisor/work/self-edit-supervisor/real-model-deepseek-v1` root. `publication.json` pins the exact native/helper/driver/engine/configuration closure. Configuration SHA-256 is `875886443bb48a2d6218a4156cffe8cad4afbabfacc3ddbe0907537baaf0e3dd`. Sanitized `data/engine/acceptance/model.done.json` SHA-256 is `cb0f49cc9d810150fa19e89670eed527788e48f21c619fae1e1af85d2425d23a`; root `evidence.json` SHA-256 is `0a8d547a5fce7245dec0abe42c692374e99e655eba14879152b62e35b6801b18`. Historical files remain failed evidence, not rewritten success.

| Observation | Actual v1 result |
|---|---|
| Model / tool calls | 19 / 20 |
| Elapsed to model evidence | 48,103ms |
| Limits | 24 model calls, 26 tools, 240 seconds, 60,000 tokens |
| Turn completion | `final_answer` |
| Permissions | Manual mode with 12 explicit fixture-tool allow rules; zero approval asks, 12 recorded tool decisions |
| Source catalogue | Create and differing immutable corrected revision; source execution unavailable and not attempted |
| Actual native actions | Open, snapshot, type, click, screenshot, close |
| Failure correction | Actual observed FAIL followed by PASS in ordered model-visible snapshots |
| Correlation | All 16 native actions matched trusted turn/call request IDs and exact model-returned receipt projections; zero orphan actions |
| Capture | Real PNG, later model `browser_capture_get` manifest inspection, Host byte/hash verification |
| Missing criterion | No `browser_navigate` tool call or native navigate action |

The 20 calls were catalogue create, open, snapshot, type, failed click, snapshot, type, snapshot, click, snapshot, click, snapshot, type, snapshot, click, snapshot, catalogue update, screenshot, capture get, close. The failed click has no native action in this sanitized projection; its precise error is not recorded here, so no stale-reference cause is asserted. The deterministic FAIL-to-PASS correction is independently proven.

The actual capture `bc_16cf52cd-b65d-436c-877c-eca0bf0a7809` matches native action `16cf52cd-b65d-436c-877c-eca0bf0a7809`: PNG SHA-256 `1ccfbe52060da9a0f1eda37c7bcd2ecd40a263f8866681119428f37fbb6c94ae`, 28,042 bytes, 636 by 760 pixels. Manifest inspection does not imply the model inspected image pixels. Close action `7fc60669-0632-4a08-99b8-878c12812360` returned `closed`.

## First failed invariant and owning correction

The task user message said, "Open the visible in-app browser, navigate once to that exact same fixture URL, and take a snapshot." The Engine separately requires successful native actions `open`, `navigate`, `snapshot`, `type`, `click`, `screenshot`, `close`. The actual model omitted `browser_navigate`. Every other boolean predicate in that validator passes in the saved evidence, including ordered correction, capture inspection, source correction, correct wire ID and call bounds. The first failed invariant is missing explicit navigation coverage, not an observed native navigation rejection. Same-URL opening may have made navigation appear redundant to the model; that is an explanation to test, not a proven internal model decision.

The failed full criterion remains `reading_evidence` / `fixture_error` / `positive_native_model_evidence_incomplete` at 48,105ms. `model.done.json` is written before full validation and is not a success record. Do not count open as navigate or relax the validator. A distinct same-URL navigation with a resulting native-ready document is valid coverage; no broader destination authority is required.

The authorized minimal correction is to the fixture user task only: explicitly order `browser_open`, then `browser_navigate` with the returned page identity/observed epoch and the exact authorized URL, before snapshot or input, even though open already loaded that URL. All remaining correction/source/PNG instructions, shipped system/tool descriptions, validators, permission paths and budgets stay unchanged. This report is the baseline evidence committed first; the fixture task is not operative system or tool-definition text. One subsequent complete bounded real attempt is authorized after a clean matching rebuild by the sole app owner. Estimated cost is one extra navigation step (~20 model calls / 21 tools, under 90 seconds relative to measured v1), not a guarantee or authority for chained retries.

## Cleanup and limits

Root evidence attests actual selected visible Chat, separate main and automation profile/process births, native closure, parent acknowledgement, outer closure, shutdown and both jobs stopped. The saved model record is pre-drain: retained listeners=1 and the other three Host custody counts=0. Root v1 evidence does not expose final Host counters, so four final zeros must not be invented. Subsequent success must include actual Engine post-drain evidence with all four counters zero plus retained parent/native ACK and stopped jobs; `model.done` alone cannot establish cleanup.

No arbitrary Playwright source runner is activated by this typed visible-browser test. Synthetic DOM event semantics, no trusted user activation, and the existing subresource/worker network limitations remain explicit. No user desktop/profile, public fixture endpoint or credential endpoint is introduced.
