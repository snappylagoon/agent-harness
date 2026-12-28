# Experimental

Some areas are kept and tested but are not part of what the project stands behind. They are marked **experimental**: no one asked for
them to stay active (docs/specs/investigations/03-scope-and-consumer.md, section 5, "freeze"), nothing exercises them against a real vendor
in offline CI, and they are about 4,000 lines.

## What "experimental" promises

- **No stability.** Names, options, wire shapes and behaviour may change in any commit, and the area may be removed. A change to it is
  not listed under "Changed (public API)" in `CHANGELOG.md` (an "Experimental" entry says what moved, when someone remembered).
- **Not in the default set.** `config/plugins.yaml` and `config/plugins.consumer.yaml` do not mount an experimental plugin.
- **Loud.** `host.doctor()` (and `bun run doctor`) prints a warning line for every experimental plugin that is loaded.
- **Still tested.** Its scenarios keep running with `bun test`; a failing one is fixed or the area is removed, not skipped.
- **No new work** unless a consumer needs it, at which point the area is either promoted (this page loses its row) or removed.

## What is experimental

| Area | Where | Why |
|---|---|---|
| The `pi` CLI harness | `harnesses/bindings/Pi.ts`, `plugin-harnesses/Pi` (harness id `pi`) | Stub-tested only: no real Pi run in offline CI |
| The `codex` CLI harness | `harnesses/codex/` (`CodexAppServerHarness`), `plugin-harnesses/Codex` (harness id `codex`) | Enabled in the desktop profile using the existing ChatGPT CLI login. Native model discovery and a managed engine account turn passed with CLI 0.177.4; live account approval, cancellation, resume and interactive sign-in remain pending. Explicit catalogue routes still use the gateway |
| The `grok` harness | `harnesses/acp/`, `plugin-harnesses/Grok` (harness id `grok`) | Tested against a stub ACP agent and scripted peers only; the auth method, the permission request, resume and the version to record are unconfirmed until the live gate (`tests/live/GrokLive.test.ts`). Bundled, but its desktop row is off |
| The `antigravity` harness | `harnesses/acp/`, `plugin-harnesses/Antigravity` (harness id `antigravity`) | Tested against a stub ACP agent and scripted peers only; the auth method, the permission request, resume, `--gemini-dir` and the version to record are unconfirmed until the live gate (`tests/live/AntigravityLive.test.ts`). Bundled, but its desktop row is off |
| The model gateway and its three codecs (`anthropic`, `openai-chat`, `openai-responses`) | `harnesses/model-gateway/` | The only path to Claude Code or Codex on a model that is not the vendor's; some error and chat-streaming shapes were never run against a real client, and Bedrock and Ollama were never called behind it (docs/MODEL_GATEWAY.md, "Not verified") |

Not experimental, although they appear in the same investigation: the own loop (`agent-harness`) and the Claude Code binding
(`claude_code`, a plugin row in the default file; it uses the gateway only when the agent's model is not Anthropic's; its run on the person's own login is
covered by stubs and a pending live gate), the **availability probe**, **Sign in** and the **harness choice** (Settings > Harnesses, the composer's Harness
selector, the session `harness` field: `harnesses.status`, `harnesses.models`, `harnesses.sign_in`; docs/SUBSCRIPTION_HARNESSES.md) which are part of the stable
Settings page and work for all four subscription harnesses whether or not a row is mounted (a harness that is not mounted is refused by the router at the turn),
feedback,
approvals, jobs, sub-agent sessions and stale-turn recovery (kept by the consolidation cut, docs/specs/CONSOLIDATION_PLAN.md, "Kept although"), and branching and regenerate (services, nothing to opt out of; not marked).

## How to opt in

1. Add the rows of `config/plugins.experimental.yaml` to your plugins file, beside `own` and `router`:

   ```yaml
   - id: pi
     module: "@agent-harness/plugin-harnesses/Pi"
   - id: codex
     module: "@agent-harness/plugin-harnesses/Codex"
   - id: grok
     module: "@agent-harness/plugin-harnesses/Grok"
     options: { allowAmbientLogin: true }   # the person's own `grok login`; or apiKeySecret: "secret:env:XAI_API_KEY"
   - id: antigravity
     module: "@agent-harness/plugin-harnesses/Antigravity"
     options: { allowAmbientLogin: true }   # the person's own `agy` Google sign-in; geminiDir: <path> (off by default) adds --gemini-dir
   ```

2. The CLI must be installed and its version recorded (docs/HARNESSES.md). A row is `allowAmbientLogin: false` unless you set it: the
   agent names the model the CLI runs on. (`claude_code` is the exception: naming it with no model is the own-login route, docs/HARNESSES.md.)
   The packaged desktop app has `grok` and `antigravity` rows in `apps/agent-harness-api/resources/plugins.desktop.yaml`, both `enabled: false`: set `enabled: true` to offer one
   (the modules are in `BUNDLED_MODULES`). Codex is bundled and enabled with `allowAmbientLogin: true`; Pi is not in the desktop file.
3. `host.doctor()` now warns `plugin pi is experimental ...`. That is expected.

`tests/host/Experimental.test.ts` keeps this honest: the default files mount none of them, and the opt-in file boots beside the consumer
set. The list of experimental plugins is `EXPERIMENTAL_PLUGINS` (`packages/host/src/Doctor.ts`).

## Promoting or removing

Promote: delete its row here, add the plugin to the default file, drop the entry from `EXPERIMENTAL_PLUGINS`. Remove: delete the
code, its tests, steps and fixtures (never skip them), and list it under "Removed" in `CHANGELOG.md`.
