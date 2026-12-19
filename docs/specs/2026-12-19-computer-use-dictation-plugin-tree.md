# Computer-use + dictation plugin dependency tree & multi-screen support

Status: Built (multi-screen 1..N enumeration in Rust, protocol and `plugin-computer-tools`; `PluginCapability.Dictation` + `ctx.dictationPort` in kernel/host; `@agent-harness/plugin-dictation` providing `ctx.dictation`; `@agent-harness/plugin-computer-tools` providing `ctx.computerUse`; `@agent-harness/plugin-computer-use-dictation` injecting `["dictation", "computerUse"]`).

## 1. Relationship with `references/freefall`

`agent-harness` already ported two halves of `references/freefall` into separate subsystems:

| Subsystem | Ported from `references/freefall` | Current home in `agent-harness` |
|---|---|---|
| **Dictation** | `EnergyVAD`, adaptive floor + noise escape (`vad.py`), `-55 dBFS` silence guard & noise-tag stripping (`utterance.py`), 250 ms hangover early transcription (`early.py`), 1 s partial drafts | `packages/host/src/speech/` (`Vad.ts`, `TextCleanup.ts`, `EarlyTranscription.ts`, `PartialTranscription.ts`, `SpeechService.ts`) |
| **Computer use** | Safety gate (terminal shell deny, destructive combos, name floor), cheap decision model (`decide/`), double-Esc stop + takeover detector (`interrupt_win.py`), `OWN_INPUT_TAG`, 15 ms/char `SendInput` pacing (`act/windows.py`) | `packages/host/src/computer/`, `packages/plugin-computer-tools/`, `apps/agent-harness-app/src-tauri/src/computer/` |

### What Freefall has that connects them (still missing here)

1. **Spoken stop-word interception (`freefall/audio/utterance.py` → `is_stop`):**
   While computer-use is acting, whole-utterance stop phrases (`"stop"`, `"cancel"`, `"abort"`, `"freeze"`, plus multilingual equivalents) immediately revoke/stop the active computer grant instead of queuing a new turn. Whole-utterance matching ensures `"stop the timer"` still runs as a normal task.
2. **Voice-to-computer session bridge (`freefall/audio/voice.py` → `VoicePipeline`):**
   Dictation currently only inserts text into the chat composer draft (`apps/agent-harness-app/src/features/dictation/`). Freefall routes finalized (and optionally early/partial) utterances directly into the active computer-use session, with optional `addressed_to_agent` / `intent_complete` gating.
3. **Multi-screen (1..N displays) awareness (`freefall/capture/displays_win.py` + `displays.py`):**
   Enumerates active monitors via `EnumDisplayMonitors` + `GetMonitorInfoW` (`MONITORINFOEXW`), sorted primary-first then left-to-right, top-to-bottom (`(!is_primary, x, y)`), using virtual-screen coordinates (negative origins for monitors left/above primary), and maps windows to their display. *(Now built in `agent-harness` — see Section 3.)*

## 2. Plugin dependency tree: `dictation` + `computer-use` → `computer-use-dictation`

### Is plugin-to-plugin composition possible today?

**Yes.** The kernel runs on Cordis (`@deepseek-ai/cordis`), which natively supports a service dependency DAG (`packages/kernel/src/Plugin.ts`):

- Any plugin can provide a named Cordis `Service` (`class FooService extends Service { constructor(ctx) { super(ctx, "foo"); } }`).
- Any downstream plugin declares `inject: ["foo", "bar"]`. Cordis holds the downstream plugin in `pending` until **all** injected services are provided, mounts it once ready, re-applies it if an upstream plugin reloads, and disposes it automatically if either upstream plugin unmounts.
- `guardCtx` (`packages/kernel/src/CapabilityCtx.ts`) passes non-registry service properties through transparently, so plugin-provided services work with the capability proxy without kernel hacks.

### Why it doesn't compose out of the box yet

1. **Dictation is not exposed as a kernel service or plugin:** `SpeechService` lives in `packages/host/src/speech/` behind REST/WS methods. As noted in `2026-12-18-migrate-dictation-plan.md`, moving the speech engine child process and `speech.*` methods out of core is blocked on `plugin.<id>.<method>` and the native audio bridge — **however**, exposing a narrow host port `ctx.dictationPort` (the exact same pattern as `ctx.computerAutomation` and `ctx.browserAutomation`) does **not** require moving `SpeechService` out of core.
2. **`plugin-computer-tools` does not provide a Cordis service yet:** It registers `turnTools`, but does not export a `Service` key that another plugin can `inject`.

### Proposed dependency tree

```mermaid
flowchart TD
    HP["Host ports: ctx.dictationPort, ctx.computerAutomation"]
    D["plugin-dictation (provides ctx.dictation)"]
    C["plugin-computer-tools (provides ctx.computerUse)"]
    CD["plugin-computer-use-dictation (inject: dictation, computerUse)"]

    HP --> D
    HP --> C
    D --> CD
    C --> CD
```

| Layer | Package | Capabilities | Provides / Injects | Responsibility |
|---|---|---|---|---|
| **Kernel seam** | `@agent-harness/kernel` | `PluginCapability.Dictation` (`"dictation"`) | Augments `Context` with `dictationPort`, `dictation`, `computerUse` | Narrow `IDictationPort` (status, subscribe to phrase/partial events, stop/cancel) guarded in `CapabilityCtx.ts` like `computerPortView` |
| **Dictation plugin** | `@agent-harness/plugin-dictation` | `["dictation"]` | Provides `ctx.dictation` (`DictationService`) | Wraps `ctx.dictationPort`, normalizes phrases (`isStopUtterance` ported from Freefall's `utterance.py`), emits typed phrase/stop subscriptions |
| **Computer-use plugin** | `@agent-harness/plugin-computer-tools` | `["turn_tools", "computer_automation"]` | Provides `ctx.computerUse` (`ComputerUseService`) | Existing 8 `computer_*` tools + service API for downstream plugins (`status`, `revokeActiveGrant`, `isDriving`) |
| **Bridge plugin** | `@agent-harness/plugin-computer-use-dictation` | `["contribute_skills", "events_publish"]` | `inject: ["dictation", "computerUse"]` | Mounts only when both `plugin-dictation` and `plugin-computer-tools` are active. Intercepts spoken stop words to immediately revoke active computer grants; optionally routes voice phrases into the active computer-use session; contributes a `computer-use-dictation` skill/mode |

### Lifecycle invariants (handled automatically by Cordis)

- If `computer-tools` is disabled (`enabled: false`), `computer-use-dictation` stays `pending` and never runs.
- If `plugin-dictation` is disabled or unmounted, `computer-use-dictation` disposes cleanly (unsubscribes its phrase listener) while `computer-tools` keeps working standalone.
- Hot-reloading either upstream plugin re-applies `computer-use-dictation` with the fresh service instance.

## 3. Multi-screen support (1..N monitors) — Built

Following `references/freefall/src/freefall/capture/displays_win.py`:

- **Rust (`apps/agent-harness-app/src-tauri/src/computer/`):**
  - `engine.rs`: `DisplayInfo` (`display_id`, `index`, `x`, `y`, `width`, `height`, `is_primary`), `WindowInfo.display_id`, `sort_displays` (primary first, then left-to-right `x`, top-to-bottom `y`, 1-based `index`), `display_for_rect` (center-point match with max-overlap fallback for multi-monitor spanning and negative virtual-screen origins), `ComputerEngine::list_displays`.
  - `windows.rs`: `enumerate_displays()` via Win32 `EnumDisplayMonitors` + `GetMonitorInfoW` (`MONITORINFOEXW`), wired into `list_displays()` and `list_windows()` (tagging every window with its `display_id`). `SendInput` pointer normalization (`virtual_desktop()`) already maps over the full virtual screen (`SM_XVIRTUALSCREEN`/`SM_YVIRTUALSCREEN`).
  - `mod.rs`: `apps` receipts now include `displays` (1..16) and per-window `display_id`.
- **Protocol & Plugin:**
  - `packages/protocol/src/ComputerAutomation.ts`: `ComputerDisplay`, `ComputerDisplayWireSchema`, optional `display_id` on `ComputerApp`, optional `displays` on `apps` receipts (`COMPUTER_CONTROLLER_LIMITS.displaysListed = 16`).
  - `packages/plugin-computer-tools/src/View.ts`: surfaces `displays` and per-window `display_id` in the `computer_apps` tool view.
  - `config/skills/computer-use/SKILL.md`: instructs the model on multi-screen selection via `displays` and `display_id`.

## 4. Open decisions before building the plugin tree

1. **Voice-to-turn routing mode:** When `computer-use-dictation` is active and a spoken phrase is *not* a stop word, should it (a) auto-submit as a turn in the active `computer-operator` session (Freefall style), or (b) keep composer-draft insertion and only handle spoken stop-words + hands-free trigger phrases?
2. **Spoken stop-word scope:** Should a spoken `"stop"` revoke only the active computer grant, or also cancel the running agent turn?
3. **Host `dictation` port boundary:** Expose `ctx.dictationPort` as a narrow read/subscribe/stop port on `Host` (fast, no rewrite of `SpeechService`), or wait for full `plugin.<id>.<method>` migration (`2026-12-18-migrate-dictation-plan.md`)?
