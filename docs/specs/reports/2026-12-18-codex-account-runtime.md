Status: Initial Codex account integration built and verified through the normal managed engine bundle on Windows, 18 December 2026. Interactive native-window sign-in, live approval, cancellation and resume remain pending.

# Codex account runtime proof

The installed unmodified CLI was `codex-cli 0.177.4`, already signed in using ChatGPT. No credentials were inspected, copied or changed. Its protocol was validated with discovery and a read-only turn before recording this version in the compatibility gate.

The initial slice mounts Codex in the desktop profile with `allowAmbientLogin: true`. Account mode keeps the selected CLI/home references, confirms ChatGPT mode with `account/read`, discovers models with paginated `model/list`, and passes the turn's chosen native model to the thread. Gateway mode remains separate. `IAiHarness.textSettings` permits native turns to bypass catalogue resolution. The normal host now honors session > type runtime > host harness precedence when building the agent, which the first managed proof revealed was missing.

The local proof built the minified `ManagedDesktopEntry.ts` with `BuildSidecar.ts --script --minify --registered-workers`, then started it in a disposable data folder with no PATH, CODEX_HOME, AWS profile or API keys in the launch environment. It used the real desktop plugin profile and launch-token authentication. The bundle retained only allow-listed installation/home references captured during the build. Through the public REST API it:

1. Refreshed Codex availability: `ready`, CLI `0.177.4`.
2. Discovered nine native models with `source: app_server`.
3. Created a normal chat, saved `harness: codex`, selected `gpt-6-luna`, and started a turn asking for `CODEX_MANAGED_OK` without tools.
4. Observed `final_answer` with the marker, recorded harness `codex` and selected model. The successful proof took 12.2 seconds including the build. The owned engine was stopped afterward.

The ignored local runner is `.tmp/codex-managed-proof.ts`; its final log is `codex-managed.log`. The earlier direct harness proof returned `CODEX_ACCOUNT_OK`. These are deliberate live subscription calls, not offline test fixtures. The native outer/window itself was not driven during this engine proof.

Focused offline checks cover account-mode rejection of signed-out/API-key accounts, model pagination/deduplication/hidden rows/repeated cursors, credential exclusion in build references and login terminals, native model forwarding without gateway settings, existing gateway/approval/failure behavior, model-cache states, wire metadata, host routing and composer default model selection. Harness package typechecking passes. Host typechecking still reports the pre-existing nullable action id in `ComputerAutomation.ts:244`; app typechecking has the existing readonly array mismatch in `features/computer/Automation.ts:74`.

One proof runner reached its stale deadline while incorrectly waiting for `completed`: the session API's successful terminal state is `final_answer`. The owned engine was stopped, the runner was corrected, and the complete proof passed. No application command went stale in the successful run.

Automatic title/fact-extraction operations remain gateway operations and may return no result without a gateway model. Native reasoning options and integrated browser OAuth are outside this first slice. Account model lists are cached per availability probe; Refresh rechecks the account.

Final focused checks passed: 42 harness/protocol cases, 32 host/API terminal and availability cases, 17 existing session-agent cases, one native host-routing case and seven composer UI cases (99 distinct cases). Harnesses and harness-plugin package typechecks passed. Golden `G00-docs` passed. Golden `G00-guards` remains red on seven repository guard checks involving unchanged naming fixtures, capability literals, truncation helpers, plugin manifests, host/storage and sessions/agent deep imports, and state guards in other features. Imports introduced by this slice use the public package entries; no ratchet exception was added or raised. The generated protocol schemas also synchronize existing workspace-folder metadata drift with its current source. The broader app-test typecheck reports existing errors in other test files in addition to the two production errors above; it is not claimed green.

Actual Windows managed-resource preparation subsequently passed in 15 seconds, including both native helpers and resource publication. Preparation exposed an existing Bun directory-rename `EPERM`; the same directory could be moved by PowerShell. A bounded fallback now uses the Windows filesystem provider, refuses an existing destination, verifies publication before replacing the install descriptor and preserves the existing path checks. Failed trial stages were removed. The engine published by this preparation then passed the same real-account REST proof in 10.4 seconds (`codex-prepared-proof.log`), confirming that the selected CLI/home references survive the preparation script's scrubbed child environment. The desktop scripts typecheck passed. The native window itself was not restarted or driven.
