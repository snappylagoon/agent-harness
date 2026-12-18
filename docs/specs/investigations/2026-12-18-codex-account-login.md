Status: Initial implementation built: desktop Codex login reuse, managed CLI/home references, native model discovery and routing. A real subscription-backed turn passed through the managed engine bundle; integrated browser sign-in and live approval/cancel/resume gates remain pending. Usage: [SUBSCRIPTION_HARNESSES.md](../../SUBSCRIPTION_HARNESSES.md); evidence: [runtime report](../reports/2026-12-18-codex-account-runtime.md). The investigation below records the original findings.

# Use a personal Codex account in the desktop app

Investigated on Windows on 18 December 2026, against the source present on `dev` during this session (latest observed commit `ec6ef524`).

## Finding

This is feasible through the existing Codex app-server harness. The installed CLI reports `codex-cli 0.177.4` and **signed in with ChatGPT**. No new login is needed for an initial integration that reuses that CLI's account. Only the version and login-status commands were run; credential files were not inspected and no model turn was sent.

The desktop integration is incomplete. Signing in again, adding an OpenAI API key, or configuring AWS would not connect the missing pieces.

## Evidence in this repository

| Area | What exists | Gap |
|---|---|---|
| Codex runtime | `packages/harnesses/src/codex/AppServerHarness.ts` implements app-server initialization, threads, streaming, approvals and interruption | Real use with a person's login is still recorded as pending in `docs/SUBSCRIPTION_HARNESSES.md` |
| Account reuse | `codex/Binding.ts`, `environment()` retains runtime variables and `CODEX_HOME`; the no-model ambient route uses the CLI's own login | `plugin-harnesses/src/Cli.ts` requires explicit `allowAmbientLogin` for Codex, and the normal session spec requires a model |
| Routing | `Binding.route()` sends an explicitly selected catalogue model through the local Responses gateway and a temporary Codex home | A Codex-native model selection must have a separate account route; it must not become a gateway model or use a temporary home |
| Desktop packaging | The own harness and router are mounted in `config/plugins.desktop.yaml` | The Codex plugin row and its import in `apps/agent-harness-api/src/Modules.ts` are absent |
| Sign in UI | Settings > Harnesses calls `harnesses.sign_in`, which opens `codex login` in a terminal and reprobes afterward | Readiness alone does not prove that the requested harness is mounted and can execute a session |
| Model picker | Harness-specific model lists and session harness selection exist | `availability/Descriptors.ts` still offers the placeholder `gpt-5`; Codex-native models need discovery and correct dispatch |
| CLI compatibility | Descriptor minimum is `0.178.0`; `codex/Protocol.ts` records the `codex-cli 0.178.` protocol | This machine's `0.177.4` is below the gate. Validate and record support for the installed version, or intentionally install a supported version; do not just lower the gate |
| Managed Windows launch | The reviewed launcher clears the environment; the outer supplies a narrow runtime environment | The selected CLI location and intended credential home need deliberate delivery through this boundary. Shell PATH and a custom `CODEX_HOME` cannot be assumed to survive |

Related paths: `packages/sessions/src/Spec.ts` (`harnessOptions` forwards `spec.model`); `packages/host/src/methods/Harnesses.ts`; `apps/agent-harness-app/src/features/chat/HarnessSelector.tsx`; `apps/agent-harness-api/src/ManagedDesktopEntry.ts`; `scripts/selfedit/ManagedDesktopOuter.rs`.

## How T3 Code and Orca inform the design

[T3 Code's Codex guide](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-codex.md) documents reuse of an existing CLI sign-in and custom `CODEX_HOME`, as well as browser/device sign-in. It also offers a separate ChatGPT account connection. Reusing an existing CLI is the smaller initial slice for this app.

The installed Orca server bundle (`resources/orcad-template/orcad-server.js`) contains Codex app-server integration, ChatGPT authentication-mode handling, and managed `ORCA_CODEX_HOME` support. This establishes local runtime/home integration, not the complete mechanics of Orca's sign-in UI. No Orca account files were inspected or changed.

[OpenAI's authentication guide](https://learn.chatgpt.com/docs/auth) distinguishes ChatGPT subscription sign-in from API-key billing. [The app-server API](https://learn.chatgpt.com/docs/app-server) supplies managed account inspection/login, model discovery and rate-limit reporting. Letting Codex own its login lifecycle avoids implementing credential storage or token refresh in this app.

## Proposed implementation

1. **Use existing Codex login.** Bundle and mount the existing Codex plugin, resolve the selected CLI, and retain its intended home through the managed launch boundary. Keep the environment narrow rather than inheriting the entire parent environment. Verify CLI protocol compatibility before declaring the connection ready.
2. **Make the route explicit.** Distinguish a catalogue/gateway model from a Codex-account model in the session/harness contract. Pass a discovered native model id to Codex's thread/turn configuration and keep the real credential home for that route. Reusing ChatGPT subscription access runs the Codex harness; it does not turn a subscription token into a general OpenAI API key for the own loop.
3. **Discover and display models.** Use app-server `model/list` for model ids and reasoning options instead of the placeholder descriptor row. Refresh after account changes and preserve existing session-setting ownership.
4. **Add integrated sign-in afterward.** An optional browser button can use `account/login/start` with `type: chatgpt`; the app opens its returned URL and waits for completion. The existing terminal-based login can remain the initial path. Use the existing harness availability bus for readiness invalidation, with a typed account event if richer account details need separate invalidation.
5. **Prove the vertical slice.** From a normal managed Windows build, reuse the existing login, select a discovered Codex model, stream one short response, answer an approval, cancel a turn and resume a thread. Check missing CLI, incompatible version, signed-out account and restart behavior with focused fixtures and the relevant golden checks. Run any subscription-backed model call deliberately; none was made during this investigation.

## Account lifecycle for integrated sign-in

| State | Event | Next state / effect |
|---|---|---|
| Unknown | Inspect account | Checking |
| Checking | Account result | Ready(account summary) or SignedOut |
| Checking | Inspection failure | Failed(error, retry action) |
| SignedOut / Failed | Sign in | StartingLogin |
| StartingLogin | Login-start result | SigningIn(loginId, browser URL) |
| SigningIn | Matching completion succeeds | Reinspect account, then Ready |
| SigningIn | Matching completion fails | Failed(error, retry action) |
| SigningIn | Cancel | Cancel that loginId, then SignedOut |
| Any | Stale completion from another attempt | Ignore |

Use the existing enum-object/discriminated-union pattern and one owner for this lifecycle. Keep vendor credentials with Codex. Reusing a shared CLI home also shares its account state, so any future sign-out action must make that scope clear.

## Recommended first slice

Implement **Use existing Codex login** through a correctly routed native Codex model and a real managed-desktop turn. That would use the account already present on this machine, without AWS SSO or a new API key. Add the integrated browser sign-in button once the runtime path works.

No production code, credential settings or installed CLI versions changed. A slow static bundle scan was stopped and replaced with a bounded string lookup; no started process was left running.
