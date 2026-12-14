# Fixed visible browser acceptance engine

This task-only entry is bundled and hash-pinned by the retained native parent's managed-desktop fixture. It is not a production launcher or a generic network/fixture endpoint. Use one matching helper/runtime/driver/engine/assets closure; the parent owns the exact debug launcher and final safe stop.

The entry calls actual `serve`, obtains that same `Host`, authenticates the private task launch credential and uses its caller/tenant to create the visible session. It creates its own HTML listener/grant, uses normal narrow session tool allow rules, and later calls actual `Host.generate` with the configured DeepSeek provider. The model chooses all tool calls. No fake executor or manually authored action loop is substituted.

Required private engine environment:

- `AGENT_HARNESS_DATA_DIR`: absolute fresh task data directory; never user data.
- `AGENT_HARNESS_BROWSER_ACCEPTANCE_DIR`: absolute nonempty child directory of that data directory.
- `AGENT_HARNESS_BROWSER_ACCEPTANCE_CONFIG_DIR`: the pinned directory containing the existing `model_labs.yaml` and `model_providers.yaml` reference-only configuration.
- The parent's ordinary private engine launch/native-controller bootstrap fields.
- Existing `DEEPSEEK_API_KEY` reference resolved only in the engine Host. Never copy it into install metadata, logs, model inputs, native desktop/WebView environment or browser content.

No `--agent-model` argument is accepted on the positive path: this fixed entry selects `deepseek:deepseek-flash`. Actual managed `--check`/`--help` behavior remains available without fixture creation or provider secret access.

For the parent's real cleanup gate before model calls, set `AGENT_HARNESS_BROWSER_ACCEPTANCE_MODE=cleanup_probe`. This fixed branch does not read a provider credential or call a model. After normal Chat selection/start.once it prepares one real open command against the actual Host listener and waits for the real native receipt. It writes `probe.opened.json` marked `model_driven:false`, closes Host inputs and waits for C's retained Closing channel to acknowledge exact page/listener cleanup. `evidence.json` remains explicitly a trusted-setup cleanup probe, never model/browser acceptance. The config-directory/provider-reference requirements above apply only to model mode.

The approved scrubbed debug selector instead supplies only `--data <task-data> --browser-acceptance-mode cleanup_probe --browser-acceptance-dir <task-data-child>`. The fixed aliases are consumed/removed before `serve`; unknown, duplicate, malformed or provider-mode aliases refuse. The directory is checked again inside the task data root. No arbitrary environment/argument map is introduced. Parent native code owns the strict selector/path/ACL checks and default/release refusal; this task entry does not grant release activation.

The entry writes session-only nonsecret `ready.json`, exactly `session_id`, `mode`, `model`, `state` and `tools`; it has no fixture URL. The parent must complete release/controller rotation, display that Chat in the normal app, verify its current native controller, then create `start.once` in the same private task directory. Only after that confirmation does the same Host issue its fresh listener/grant. The entry fences the captured controller across issuance and open preparation; a later rotation refuses instead of restoring a grant or retrying an action. Issuing the fixture during probation would let the legitimate release drain invalidate its listener before the first open.

The selection wait is bounded to 120 seconds. Generation is bounded to 24 provider calls/steps, 26 recorded tool calls, 240 seconds and 60000 tokens; only the eight typed browser and four catalogue tools are enabled. Synthetic content intentionally produces FAIL before a corrected PASS. Provider/model IDs, actual stored receipts, source history, verified PNG manifests and cleanup counts become `model.done.json`; `evidence.json` additionally requires Host page/PNG/listener drain. A blocked run writes `failure.json` with a closed stage and allowlisted domain/fixture/native error codes. Minified exception names, arbitrary messages/details, stacks, credentials and request contents are excluded. The stages distinguish fixture issuance, open preparation, native receipt wait and custody drain.

This entry does not prove its own native launcher, visible Chat selection, retained process birth, parent cleanup acknowledgement or safe stop. Those remain the parent's measured acceptance. The API cleanup relay stays alive with progress heartbeats until that parent stops the server; a bounded parent driver must report unknown cleanup rather than kill live custody. Arbitrary Playwright source execution stays unavailable. All task data/profiles/processes must be cleaned by their owning parent after exact close/exit proof.
