# Subscription harnesses

This page is for a person who has a Claude, ChatGPT, SuperGrok or Google AI plan and wants to run a session in agha with the matching coding CLI as the loop. It says what a subscription harness is, how to sign in, the policy rules agha keeps, how to pick a harness, and what to do when it does not work. The code, the state tables and the protocol are in [HARNESSES.md](HARNESSES.md) and [ACP.md](ACP.md); the plan is [specs/2026-12-17-subscription-harnesses-plan.md](specs/2026-12-17-subscription-harnesses-plan.md).

## What a subscription harness is

A harness is the program that runs the loop of one turn ([HARNESSES.md](HARNESSES.md)). A **subscription harness** is a vendor's own coding CLI that the person installed and signed in to. agha starts that unmodified binary as a child process and reports what it does (messages, tool calls, approvals) like any other harness. The vendor's login and quota pay for the model. agha never reads or stores the vendor token.

| Harness id | CLI | Runs over | Login command | Minimum version | Install hint |
|---|---|---|---|---|---|
| `claude_code` | `claude` | `claude -p` stream-json | `claude auth login` | 2.1.0 | `npm install -g @anthropic-ai/claude-code` |
| `codex` | `codex` | `codex app-server` (JSON-RPC) | `codex login` | 0.177.4 | `npm install -g @openai/codex` |
| `grok` | `grok` | ACP: `grok agent stdio` | `grok login` | 0.1.0 (placeholder) | Install the Grok CLI from docs.grok.com/build/cli |
| `antigravity` | `agy` | ACP: `agy acp` | none: `agy` signs in on first run | 0.1.0 (placeholder) | Install the Antigravity CLI from antigravity.google/docs/cli |

The table is `HARNESS_DESCRIPTORS` in `packages/harnesses/src/availability/Descriptors.ts`; the app and the probe read the same rows. The versions of `grok` and `agy` are placeholders: no vendor login was available when they were written, and a live check settles them (see "What is not verified").

Status: `claude_code` is supported. `codex`, `grok` and `antigravity` remain [experimental](EXPERIMENTAL.md). The desktop profile mounts Codex with account login enabled; Grok and Antigravity remain off. Probing, Sign in and the harness choice are part of the stable Settings page.

## Sign in from Settings

Open **Settings > Harnesses**. Each of the four harnesses shows a state (`harnesses.status`, `HarnessAvailability`): `missing`, `outdated`, `unsupported_version`, `signed_out` or `ready`. A `missing` or `outdated` row shows the install hint. A `signed_out` row has a **Sign in** button.

For **Codex**, an existing ChatGPT CLI login is reused. On Windows, build or prepare the desktop app from the shell where `codex login status` works. Preparation captures the CLI installation and `CODEX_HOME` (or the default user `.codex` directory) as non-secret references. The probe, account discovery, turns and sign-in terminal use that selected home. Rebuild after moving the CLI or changing the selected home. In Settings, press **Refresh**, then choose **Codex** in the composer's Harness section and select one of its discovered models. No AWS SSO profile or OpenAI API key is required for these turns. Sign-in remains `codex login` in a terminal; an integrated browser login button is not implemented.

1. **Sign in** calls `harnesses.sign_in` (`POST /api/v1/harness/harnesses/{harness_id}/sign_in`, scope `terminals:run`). The host opens one terminal titled "<Name> sign in" and types the login command of the table above.
2. You finish the login in that terminal, in the vendor's own page or prompt. agha does not see it.
3. When the terminal exits or is closed, the host probes again. A first probe that changes the state publishes the fact event `harness.availability_changed` (`harness_id`, `state`, `previous_state`, `probe_id`), and the page refreshes from it.
4. A closed terminal with the state still `signed_out` changes nothing: press **Sign in** again to retry. A second press while a login terminal is open returns the same terminal (one login per harness).

Limits: the button needs the host to allow terminals (`terminals.enabled`, else `terminals_not_configured`) and an operator caller (else `session_forbidden`). A harness that is not `signed_out` answers `harness_not_signed_out` (409). Antigravity has no login command, so the app shows the text and no button (`harness_no_login_command`, 422): run `agy` once in a terminal and sign in there. The state machine and the event table are in [HARNESSES.md](HARNESSES.md), "Sign in and the availability event".

## The policy rules

These rules hold for all four harnesses. The text comes from the plan, "Policy constraints" and "Safety rules"; the vendors' terms changed several times in 2026, so read them again before you release a build.

- **agha spawns the unmodified binary the person installed.** It does not patch the CLI, proxy its traffic, store its tokens, resell usage, or share one login between people.
- **No token handling.** agha offers no Claude.ai login of its own and never reads the vendor's credential files. Anthropic's terms say a third-party app must not offer Claude.ai login or handle subscription credentials; the allowed path is that the person signs in to the unmodified `claude` binary and the app runs it. The product name does not use "Claude Code" or "Anthropic".
- **One login per harness and per person.** The login is the person's own, cached by the CLI in the person's own home folder.
- **The ambient env is filtered.** The child starts from an allow list (the runtime names such as `PATH`, `HOME`, `USERPROFILE`, proxy and CA variables, and the folder that holds the CLI's own login). `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are **not** copied from the host into the child unless the person chose an API-key route for that harness. This stops a silent change of account (a key in the shell replacing the login the person chose). The same list is used by the availability probe.
- **A key is a reference, never a value in argv.** The only API-key route is Grok's `apiKeySecret: "secret:env:XAI_API_KEY"` on the plugin row: it is resolved when a turn starts, set in the child's environment only, never logged, and forgotten when the turn ends. A token in argv is never used.
- **Nobody to approve, no write.** A harness that could write does not start without an approver (`cli_approval_unavailable`). Defaults ask the person; they do not bypass approvals.
- **Windows.** Child processes run with `windowsHide`, captured stderr and a `.cmd` shim resolver; a stop kills the whole tree with `taskkill /T /F`.
- **v1 of `agha acp` and of the ACP harnesses use no client file or terminal methods:** the vendor agent works on the folder itself.

The Settings page (`apps/agent-harness-app/src/features/settings/HarnessesTab.tsx`) carries a short notice of the first rules next to Sign in.

## Picking a harness

- **Composer.** The **Harness** section of the Model Selector popover (above Reasoning) offers "agha" (our own loop, marked as the default) and the harnesses that are `ready`; one that is not ready is disabled and says why. See [APP.md](APP.md#the-composers-harness-selector-and-models-per-harness).
- **Session settings.** The **Harness** field of the session settings dialog is the same choice. Both write the `harness` key of the session's settings layer (`sessions.settings.update`); resetting to the default removes the key. A new session takes the draft choice. The router picks by id and never falls back: an id that is not mounted fails the turn with a message that lists what is mounted.
- **`claude_code` with no model** runs on the person's own login (the ambient route); the row needs no `allowAmbientLogin`. A signed-out login ends the turn `failed` with `cli_signed_out` and a message that names the Sign in button.
- **`codex` with `allowAmbientLogin: true`** uses its ChatGPT account and sends the selected native model to `thread/start` or `thread/resume`. The selected reasoning choice is validated/adapted against that model's advertised capabilities and sent as `turn/start.effort` (`off` becomes Codex's `none`). An unset choice leaves the CLI default in charge. The picker preserves native levels and their default from `model/list`, including Max, Ultra and Persistent where advertised. Without ambient login, an explicit catalogue model retains the gateway route. Account turns bypass gateway model-settings resolution; the CLI owns generation limits. Auxiliary automatic titles and fact extraction still need a gateway model and may produce no result without one.
- **`grok` and `antigravity`** need `allowAmbientLogin: true` on their row for the person's own login. The model the agent names is not forwarded: the vendor agent picks its own.

## Models per harness

`harnesses.models` (`GET /api/v1/harness/harnesses/models`) lists, for each `ready` harness, the models its CLI takes by name. When a harness is chosen, the Model Selector shows that list as one group named after the harness instead of the gateway's provider groups.

| Harness | Models |
|---|---|
| `claude_code` | aliases `sonnet` (default), `opus`, `haiku`, and the ids `claude-sonnet-4-6`, `claude-haiku-4-5` |
| `codex` | Live account models from app-server `model/list`, after `account/read` confirms ChatGPT mode (`source: app_server`); no placeholder fallback |
| `grok`, `antigravity` | from ACP discovery (`session/new`); the descriptor list is empty, so until the host's discovery seam is filled the list is empty |

## Troubleshooting

| What you see | State or code | What to do |
|---|---|---|
| "missing" in Settings | `missing`: the executable is not on `PATH`, or its version command failed or timed out | Install it (the hint in the row), then reload Settings. On Windows the CLI must resolve as `claude.cmd`, `codex.cmd`, `grok.cmd` or `agy.cmd` (or `.exe`) |
| "outdated" | `outdated`: the version is below the minimum | Update the CLI (the table above) |
| "unsupported version" | `unsupported_version`: newer than the recorded version, and the row holds newer versions back | Wait for a release that records it, or use the recorded version. A turn refuses an unrecorded version with `cli_version_unsupported` |
| "signed out", or a turn fails with `cli_signed_out` | `signed_out` | Press **Sign in**, finish the login in the terminal, close it. Settings probes again by itself |
| A state that looks wrong right after you changed something | a stale probe | The state is cached (the Claude check for 30 seconds). Close and reopen Settings, or finish a Sign in: a result older than the newest one is ignored, a newer one replaces it |
| A `.cmd` shim is not found (Windows) | `missing` although the CLI works in your shell | The probe looks for the names in the table's `windowsNames` on `PATH`. Put the folder of the shim on the `PATH` of the app, then restart it |
| A turn hangs | none | Cancel it. The host kills the whole process tree (`taskkill /T /F` on Windows), not only the leader. An ACP agent that does not confirm a cancel in time is killed too |
| The turn fails before it starts: "no approver" | `cli_approval_unavailable` | The harness could write and nobody can answer approvals (a non-interactive caller). Run the session with someone to approve |
| Sign in does nothing or is refused | `terminals_not_configured`, `session_forbidden` | The host was started without terminals, or the caller is not an operator |
| `grok` or `antigravity` is not in the chooser | the plugin row is off | Set `enabled: true` on its row in `apps/agent-harness-api/resources/plugins.desktop.yaml`, or add the rows of `config/plugins.experimental.yaml` ([EXPERIMENTAL.md](EXPERIMENTAL.md)), with `allowAmbientLogin: true` |

## What is not verified

Codex account discovery and a normal managed engine session turn were verified on Windows with CLI 0.177.4 ([report](specs/reports/2026-12-18-codex-account-runtime.md)). Scripted tests cover approvals and failure. Real account approval, cancellation, resume and interactive sign-in through the native window remain pending. The other vendor gates are:

- `claude_code` on the person's own login (the stub covers the flags, the filtered env and `cli_signed_out`).
- `grok`: `tests/live/GrokLive.test.ts` (`AGH_LIVE_GROK=1`): the version, the `authenticate` method, the permission request, `session/load`.
- `antigravity`: `tests/live/AntigravityLive.test.ts` (`AGH_LIVE_ANTIGRAVITY=1`): the version, the auth methods, the permission request, `session/load`, `--gemini-dir`.

Known gap: the `claude_code` plugin row is in `config/plugins.yaml` but not in `BUNDLED_MODULES` or `apps/agent-harness-api/resources/plugins.desktop.yaml` today (HARNESSES.md, "Known limits").

## See also

- [HARNESSES.md](HARNESSES.md): the port, routing, process lifecycle, probe, ACP harnesses and how to add one.
- [ACP.md](ACP.md): the Agent Client Protocol, the verified method table, and `agha acp`.
- [EXPERIMENTAL.md](EXPERIMENTAL.md): what experimental promises and how to opt in.
- [Plan](specs/2026-12-17-subscription-harnesses-plan.md).
