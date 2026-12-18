# Migrate dictation toward a plugin: what can move, what is blocked

Status: Proposed, 2026-12-18 (nothing built)

This is the last candidate of the plugin migration list. It is the hardest one. This page is candid: most of dictation cannot move today. The page says which parts can, which parts wait for the native bridge, which parts wait for `isolation: worker`, and which parts wait for a seam that no plan has yet.

## Goal

Decide if dictation (speech capture and transcription) should become a plugin on the new seams ([plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md), [docs/PLUGIN_CAPABILITIES.md](../PLUGIN_CAPABILITIES.md)). If yes, set the order. Say what the move would prove.

## Answer in short

- Do not migrate dictation now. Keep it in core.
- One part is already a plugin: the `local` provider (see "What exists today").
- Four blockers stop the rest. Two are named in the plan (native bridge w8, worker isolation w9). Two are not in the plan at all: a seam for plugin protocol methods and streams, and a seam for plugin-owned settings pages.
- The engine does not need `isolation: worker` for a bundled plugin. It needs a host-owned process, which a worker cannot start.
- Revisit after computer use has proved w8 and w9. Until then do only the small core clean-up (step d0).

## What exists today

### Host

- The speech code is `packages/host/src/speech/` (18 files, 2523 lines). `SpeechService.ts` holds the session, the phrase cutter and the queue. It takes one function, `transcribe(wav, language, model, signal, hints)`, and no host handle (`SpeechService.ts:43-62`).
- The session machine is `reduceSession` (`packages/host/src/speech/SessionState.ts:36-55`). Its table is at `SessionState.ts:3-9`.
- Nine methods are in `packages/protocol/src/methods/Speech.ts:102-240`: `speech.status`, `download`, `download_cancel`, `model_remove`, `start`, `audio`, `consent`, `stop`, `follow`. `speech.audio` and `speech.follow` are WebSocket only (`Speech.ts:178`, `Speech.ts:225`). The scopes are `speech:read` and `speech:write` (`packages/protocol/src/Scopes.ts:55-56`).
- The API binds each method by name in `apps/agent-harness-api/src/Bindings.ts:689-728`. The host exposes them as fixed methods (`packages/host/src/Host.ts:1233-1253`) and builds one `SpeechState` on first use (`Host.ts:3670-3676`).
- The `local` provider is already a bundled plugin: `packages/plugin-providers/src/Local.ts:12-22` serves protocol `transcribe_cpp`. It reads the engine from the kernel service `localTranscriber` (`Local.ts:22`). The host mounts that seam from its option (`Host.ts:1775`, option at `Host.ts:524`). The row is in `config/plugins.yaml:57-59`.
- The engine is a supervised Bun child, not a Bun Worker. `ChildEngine` starts it with `Bun.spawn` and `windowsHide: true` (`packages/host/src/speech/ChildEngine.ts:108`) and a four-key environment (`ChildEngine.ts:30-40`). In a compiled program the child is the program itself with `BUN_BE_BUN=1` (`ChildEngine.ts:218`, `ChildEngine.ts:281-282`). The engine folder holds `worker.js` and native libraries as plain files (`ChildEngine.ts:219`, docs/COMPILED_BUILD.md, "The bundled speech engine").
- `WORKERS` has two rows only: `extractor` and `grep` (`packages/core/src/Workers.ts:10`, `Workers.ts:21-24`). There is no speech row. The task note that speech workers are in `WORKERS` is not true. The engine is not a `WORKERS` worker.
- The ratchet records one URL lookup in the engine code (`tests/guards/ratchet-exceptions.json:131`, `bundleUrlLookup`).
- Remote transcription needs no speech code. A provider of protocol `openai` with another host's `/api/v1/ai` as `base_url` is enough (docs/DICTATION.md:150-157). `tests/api/SpeechRemote.test.ts:1-30` proves it with two hosts in one process.
- Consent is a per-address file `<dataDir>/speech/consent.json` (`packages/host/src/speech/Consent.ts`, `packages/host/src/methods/Speech.ts:14-18`). The destination table is in docs/DICTATION.md:140-148.
- The host log is `<data>/speech/host.log` (docs/BUNDLE_CONTRACT.md:13).

### Settings

- There is no host setting for dictation in the settings ladder. A search of `SettingsGuard.ts` and `packages/sessions/src` finds nothing for speech.
- The "settings" are app preferences in browser storage: key `agent-harness-app.voice` (`apps/agent-harness-app/src/features/dictation/VoicePrefs.ts:1-2`, `VoicePrefs.ts:30`). They are `language`, `deviceId`, `shortcutMode`, `model`, `liveText`, `vad`, `early` (`VoicePrefs.ts:18-28`). They go to the host as `speech.start` options (`Speech.ts:159-169`).
- The "capability toggle" is not a switch. It is a pure platform decision, `decideDictationCapability` (`apps/agent-harness-app/src/features/dictation/Capability.ts:47-55`). It answers Web, Native or Unavailable. Do not confuse it with a plugin capability.

### App and shell

- The composer button is a pure state (`ButtonState.ts:1-12`, `ButtonState.ts:60`). The controller and reducer are `DictationController.ts` and `DictationState.ts`. The sender is `FrameSender.ts` (docs/DICTATION.md:38).
- Capture has two sources. Web capture is first choice (`Capability.ts:51`). Native capture is the fallback when web media is not reliable (`Capability.ts:52`), for example Linux without media streams.
- Native capture is Rust code: `apps/agent-harness-app/src-tauri/src/audio_capture.rs` (431 lines, cpal). It has three Tauri commands: `dictation_native_available`, `dictation_capture_start`, `dictation_capture_stop` (`src-tauri/src/lib.rs:324`). Frames flow to the page on a Tauri `Channel` (`NativeAudioSource.ts:3`, `NativeAudioSource.ts:98`). The page calls them with a raw `invoke` (`NativeAudioSource.ts:35`, `NativeAudioSource.ts:114`).
- The OS microphone permission code is in `audio_capture.rs` and `lib.rs:327-329` (`install_main_webview_permissions`, `enable_media_stream`). See docs/APP.md, "Native microphone capture" (line 895 onward).

### What the plugin seams give today

- Registries: `models`, `providers`, `harnesses`, `tools`, `skills`, `prompts`, `commands`, `ui`, `agents`, `projectTypes`, `hooks`, `turnTools` (`packages/kernel/src/Services.ts:37`). There is no registry for protocol methods, WebSocket requests or streams. A search finds no `plugin.<id>.<method>` route. The only `plugin.<id>.` name today is the event namespace (docs/PLUGIN_CAPABILITIES.md:150).
- Capabilities (docs/PLUGIN_CAPABILITIES.md:13-22): contribute, hooks, turn tools, data, files, vectors, events, host (`native`, `network`, `fs`, `secrets`, `mcp_servers`), replace. There is no `contribute_providers` or `contribute_methods`.
- `ctx.data` gives durable collections, with a public REST and WebSocket API per collection (docs/PLUGINS.md:43).
- `ctx.pluginEvents` publishes `plugin.<own id>.**` and subscribes by granted topic (docs/PLUGIN_CAPABILITIES.md:146-154).
- UI contributions are declarative data in fixed slots (docs/PLUGINS.md:391-394). A block `source` may name only the read-only methods in `UI_DATA_METHODS`. Speech methods are not in that list.
- Native bridge: spec only. `native:<cap>` parses and the tier table refuses it for `marketplace` and `self_edited`. No Rust code exists (docs/PLUGIN_CAPABILITIES.md:170-174; [native bridge spec](2026-12-18-plugin-native-bridge-spec.md):3).
- Worker isolation: spec only. `isolation` is in the config schema but a `worker` row is rejected (`packages/kernel/src/Config.ts:10-13`; [worker spec](2026-12-18-plugin-worker-isolation-spec.md):3). Drift: docs/PLUGIN_CAPABILITIES.md:144 says the field is not in the schema. The code has it. Fix that line when the page is next touched.

## Design

### Piece by piece

Column key: **Core** stays in core. **Now** can move now. **Bridge** needs `plugin_native_call` (w8). **Worker** needs `isolation: worker` (w9). **Seam** needs a seam that does not exist and is in no plan.

| Piece | Verdict | Reason |
|---|---|---|
| `local` provider, `transcribe_cpp` protocol | Already a plugin | `Local.ts:12-22`. Nothing to do. |
| `TranscribeCppBinding` and the `LocalTranscriber` port | Core | The port keeps core browser-safe (docs/DICTATION.md:61). It is a host seam, not a plugin. |
| `ChildEngine`, `DriverTranscriber`, engine worker, engine folder | Core | The engine is a child process. A plugin in a Worker cannot spawn one (worker spec:83). A bundled in-process plugin could, but the spawn rules (hidden window, minimal env, log file) are host-owned (docs/BUNDLE_CONTRACT.md:13). Keep one owner. Not a Worker row. |
| `SpeechService`, `Vad`, `SessionState`, `EarlyTranscription`, `PartialTranscription`, `TextCleanup` | Now, after the Seam | Pure logic with one injected `transcribe` function (`SpeechService.ts:43-62`). It could live in a bundled plugin in process. It has no home until plugin methods exist. |
| `ModelLibrary`, `ModelManager`, catalogue, downloads | Now, after the Seam | Files under the data folder and HTTP downloads from Hugging Face. A bundled plugin could own them. `network` is not enforced in process, so a grant is a promise only. |
| Consent store | Now | A `ctx.data` collection fits (`data:dictation_consent`). Today a JSON file. A move changes storage: needs a migration step. |
| `speech.status`, `download`, `download_cancel`, `model_remove`, `consent`, `start`, `stop` | Seam | No plugin method route exists. They are fixed in `Speech.ts:102-240`, in the generated OpenAPI file, the SDK and the CLI. |
| `speech.audio` (WebSocket request, 10 per second) and `speech.follow` (stream) | Seam, and hot path | Same seam gap, plus stream and ack semantics (docs/DICTATION.md:29-38). A worker RPC would add one more hop per frame. Not a good first move. |
| Scopes `speech:read`, `speech:write` | Seam | The scope table is core (`Scopes.ts:55-56`). A plugin method needs a scope rule. |
| Session events (`partial`, `phrase`, `final`, `empty`, `error`, `ended`) | Core now | They go on the `speech.follow` stream with a per-session cursor, not on the bus. `plugin.dictation.**` bus events can carry audit facts (session started, failed), not the stream. |
| Settings > Voice and `VoicePrefs` | Core | App-local storage, no host setting to move. A plugin `settings.tab` slot is declarative data only. Voice needs a device picker, download progress and a live model table (docs/DICTATION.md:188). It cannot be built from `table`, `key_value`, `list`, `stat`, `tabs` with read-only `source` methods. |
| Composer microphone button, controller, `FrameSender`, `WebAudioSource`, chord | Core | The `chat.composer` slot is `one` per cell and replaceable, but a plugin gives data, not a component (docs/PLUGINS.md:391). The controller owns insertion into the draft. |
| Web audio capture (`getUserMedia`, worklet) | Core | Runs in the page. No native call. No plugin gain. |
| Native audio capture (`audio_capture.rs`, cpal) | Bridge | Only the shell can open the device. It needs `native:microphone` on the fixed allow-list. See "What the bridge must offer". |
| OS permission code (`install_main_webview_permissions`, `enable_media_stream`) | Core (shell) | Shell startup code. Not a plugin concern. |
| Remote host-to-host path | Core, no code | Already a provider row. A plugin adds nothing. |
| Engine isolation for a third-party dictation plugin | Worker | Only if a `marketplace` plugin should own the engine or the downloads. Not needed for a `bundled` plugin. |

Result: the part that can move now (the provider) already moved. The rest needs a method seam first.

### Capabilities the plugin would declare

A bundled plugin `plugin-dictation` (name open) would declare:

| Capability | Why | Enforced today |
|---|---|---|
| `data:dictation_consent` | Consent per address | Yes (docs/PLUGIN_CAPABILITIES.md:138) |
| `events_publish` | `plugin.dictation.**` audit facts | Yes (w5) |
| `network:huggingface.co` | Model download | No: declared only; promise in process |
| `fs:<data>/speech:write` | Model files, host log | No: declared only |
| `native:microphone` | Native capture | No: spec only; no shell code |
| (none exists) | Register a method, a stream, a settings page | Gap: no capability names them |

A bundled plugin gets its grants automatically (docs/PLUGIN_CAPABILITIES.md:7). A `user` plugin would ask, with `native` shown as high risk (tier table, docs/PLUGIN_CAPABILITIES.md:46-55). A `marketplace` copy would be refused for `network`, `fs` and `native` until w9.

### The dictation session machine

The host owns the session (`SessionState.ts`). Today the host service is the owner of all states. In a plugin the owner changes by state. The table below keeps the existing transitions and adds the plugin-era events. Added rows are marked with `+`.

States: `Idle`, `Listening`, `Stopping`, `Error` (`SessionState.ts:14`). One session at a time. `busy` is a refusal, not a transition (`SessionState.ts:11`).

| From | Event | To | Effect | Owner of the state |
|---|---|---|---|---|
| `Idle` | `Start` | `Listening` | Open queue, VAD, warm the engine in the background | Dictation plugin (session service) |
| `Idle` | `Stop`, `Cancel`, `Fail`, `Done`, `Clear` | `Idle` | None | Dictation plugin |
| `Listening` | `Start` | `Listening` | Refuse `speech_session_busy` | Dictation plugin |
| `Listening` | `Stop` | `Stopping` | Flush the open phrase | Dictation plugin |
| `Listening` | `Cancel` | `Idle` | Drop the queue | Dictation plugin |
| `Listening` | `Fail` | `Error` | Log one line, emit `error` | Dictation plugin |
| `Listening` | `+Revoke` (a grant of the plugin is revoked, or the plugin unmounts or is killed) | `Idle` | Same as `Cancel`; stop the capture; audit fact | Host grant service raises the event; plugin handles it |
| `Listening` | `+CaptureLost` (the bridge says the device is gone) | `Error` (`device_lost`) | Emit `error` | Bridge reports; plugin owns the state |
| `Stopping` | `Done` | `Idle` | Emit `final`, `ended` | Dictation plugin |
| `Stopping` | `Cancel` | `Idle` | Drop the rest | Dictation plugin |
| `Stopping` | `Fail` | `Error` | As above | Dictation plugin |
| `Stopping` | `+Revoke` | `Idle` | As `Cancel` | Host grant service, plugin |
| `Error` | `Start` | `Listening` | Error never blocks the next start | Dictation plugin |
| `Error` | `Clear` | `Idle` | None | Dictation plugin |
| any | event for another `sessionId` | unchanged | Stale: dropped (`SessionState.ts:38`) | Dictation plugin |

Three machines stay separate. Each has one owner. None shares a flag with another.

| Machine | Owner | Where it lives |
|---|---|---|
| Host session (above) | Dictation service | `SessionState.ts` |
| Engine load and run (docs/DICTATION.md:101-104) | `DriverTranscriber` in core | Host process |
| Client recording (`DictationState`, `FrameSender`, `ButtonState`) | App | Page |
| Capture source: `Closed`, `Opening`, `Open`, `Lost` (new, for the bridge) | Shell, behind `plugin_native_call` | Shell |

### What the native bridge must offer

The bridge spec (`2026-12-18-plugin-native-bridge-spec.md`) has a call flow for one request and one reply (spec:29-41). Dictation needs more. Gaps in the spec, in order of weight:

1. **A stream.** Capture sends 10 frames per second for minutes. `plugin_native_call` is request and reply. It needs an open call that returns a channel, with the same call-flow checks at open, and with cancel on revoke (spec:43-48 already cancels an open call on revoke; the channel must follow). Without it the shell would need a polling command: not acceptable.
2. **A capability entry.** `native:microphone`, payload `{ device_id?, sample_rate, channels }`, grant scope: the whole plugin; consent owner: the shell (OS dialog plus an in-app notice); risk: high; audit events `native_mic_opened`, `native_mic_closed`. The spec table (spec:20-25) has no audio row.
3. **Device facts.** `available` (is there an input device) and a device list. Today `dictation_native_available` answers this (`audio_capture.rs`, `NativeAudioSource.ts:33-35`).
4. **Error kinds.** The wire kinds of the current capture (`device_lost`, permission denied) must map to the bridge errors and to `capability_denied`.
5. **Cancel on stop.** Stop must close the device within the same turn of the event loop. A late frame after stop is dropped (stale rule, spec:47).
6. **Who calls.** Today the page calls Tauri with a raw `invoke`. The bridge rule says no raw `invoke` (spec:13). The open question "how does the page or the worker reach the call" (spec:70-72) decides if frames pass through the host process or go straight to the page. For dictation, frames go page to host as `speech.audio` anyway. The simplest shape keeps the capture in the page and leaves the page-to-shell link as it is, with the grant check in the shell. That needs a decision before step d4.

Until these exist, native capture stays core code with a raw command. It is the documented fallback only; web capture covers Windows and macOS.

### What worker isolation must offer

The honest answer: for a bundled dictation plugin, nothing. Worker isolation is a barrier against hostile third-party code (worker spec:7-9). Dictation is a first-party feature.

If a third-party dictation plugin should ever hold `network` or `native`, then the worker mode must offer these, which its spec does not yet have:

1. **A host-owned engine call.** The worker cannot spawn (worker spec:83). The plugin must reach the engine through a `command` that the host answers by calling the `LocalTranscriber` seam. The engine stays in core.
2. **Binary payloads.** Structured clone is allowed (worker spec:35), but each phrase is a WAV of up to 30 s (about 960 KB). The spec says nothing on transfer of `ArrayBuffer`. A copy per phrase is acceptable. A copy per frame is not.
3. **A hot path.** Frames must not cross two RPC hops. Either the session service stays in the host and only the policy (consent, model choice) is in the worker, or the worker is not used for this plugin.
4. **A stream request type** in the RPC (the four messages `command`, `reply`, `event`, `cancel` have no stream; worker spec:41-46).
5. **Restart rule.** When the worker dies in `Listening`, the session goes `Error` with `speech_engine_failed`, not a silent restart (worker spec:60-65 fails closed; add the session event).

## Recommendation

Do not migrate dictation now. Reasons:

1. The only seam that would let the wire methods move (plugin methods and streams) does not exist and is in no plan. Migrating around it would mean a second, private route to the API. That breaks the plan rule of "same seams as core".
2. The valuable parts to isolate (native capture, engine) are the parts that cannot move: capture waits for a bridge with a stream, and the engine is a host-owned child process.
3. The part that is plugin-shaped already is one. What is left to move is bookkeeping (consent, model table) with little proof value.
4. The packaged-app risk is high and the proof cost is high: a real engine, a real model, a bundle build (docs/BUNDLE_CONTRACT.md:28-38). Device gates are still open for the current code (docs/DICTATION.md:214-226). Do not move code that is not yet fully proven on devices.
5. Computer use is the better proof of w8 and w9. Dictation is a worse first user: it needs a stream, a hot path and an engine.

When to revisit: all of these true. (a) A plugin methods and streams seam is built and proved by a smaller plugin. (b) w8 is built with a stream and proved by computer use. (c) The device gates in docs/DICTATION.md:214-226 are closed. Then do d2, d3, d4 in that order.

### What the move would prove (and not prove)

| Would prove | Would not prove |
|---|---|
| A plugin can own a stateful, streaming feature with its own wire methods | Worker isolation: the plugin would be bundled and in process |
| The bridge can carry a high-rate stream with consent and revoke | Third-party safety of the engine: it stays in core |
| A feature split across page, shell, host and a child process can have one owner per state | That the app UI can be a plugin: the UI stays core |
| Packaged-app rules hold for a plugin that needs native files | Remote transcription: it is a provider row today |

## Steps

Size: S is under 1 day, M is 1 to 3 days, L is more. Blocked steps are marked **BLOCKED**.

| Step | Behaviour | Packages | Tests | Size | Depends on |
|---|---|---|---|---|---|
| d0 | Make the boundary explicit in core: `SpeechService` and `ModelLibrary` take a small `SpeechHost` options object (clock, log, transcribe, data dir) and nothing else. No behaviour change. Add a guard that `packages/host/src/speech/` imports no `Host.ts`. | `host` | Existing `tests/host/Speech*.test.ts` unchanged; one guard test | S | none |
| d1 | Spec first, then build: a plugin method seam. A plugin registers a method `plugin.<id>.<method>` with a zod schema, a scope, REST and WebSocket request routes, and an optional stream. Gated by a new capability (name open: `contribute_methods`). Appears in OpenAPI and the SDK. Audited. Not about dictation: use a small plugin as the first user. | `kernel`, `protocol`, `host`, `core` | Registry gate table (`capability_denied`), generated-OpenAPI test, stream replay and cursor table, unmount removes the route, a guard against method names outside `plugin.<id>.` | L | w1 |
| d2 | Move model management into a bundled plugin: `plugin.dictation.models_status`, `download`, `download_cancel`, `model_remove`, `consent` (old `speech.*` names stay as aliases for one contract version). Consent moves to `ctx.data`, with a migration from `consent.json`. | `plugin-dictation` (new), `host`, `protocol`, `app` | Table tests for consent and download states (reuse `SpeechConsent`, `SpeechModel`, `SpeechLibrary` tests), migration test, `tests/api/SpeechCatalogueFiles.test.ts` | M | d0, d1. **BLOCKED** on d1 |
| d3 | Move the session service and its methods into the plugin: `start`, `audio`, `stop`, `follow`, with the session table above and the `+Revoke` event. Engine stays behind the `localTranscriber` seam. | `plugin-dictation`, `host`, `protocol` | `SpeechSession`, `SpeechPartial`, `SpeechEarly`, `SpeechReplay`, `SpeechWiring` reused; new table for `+Revoke` and unmount in `Listening`; `tests/api/SpeechRemote.test.ts` unchanged | L | d2. **BLOCKED** on d1 and on a stream and request type in d1 |
| d4 | Native capture through the bridge: allow-list row `native:microphone` with a stream, `audio_capture.rs` moved behind `plugin_native_call`, the page no longer calls the raw commands. | `src-tauri`, `protocol`, `app`, `plugin-dictation` | Rust unit tests for the pure `Pipeline` (exist), bridge call-flow table, revoke-while-open test, a device gate on Windows, macOS and Linux | L | w8 built with a stream. **BLOCKED** on w8 (spec only) |
| d5 | Settings > Voice and the composer button read plugin methods. UI stays core. The `UI_DATA_METHODS` list does not grow. | `app` | `tests/app` dictation tests, WebView2 pass for composer | M | d2, d3 |
| d6 | Only if a third-party dictation plugin is wanted: the policy part in an `isolation: worker` plugin that calls the host for the engine. | `kernel`, `host` | Worker proof of w9 plus a transcription call across it | L | w9. **BLOCKED** on w9 (spec only) |
| d7 | Delete the core code that moved: `Speech.ts` methods, `Bindings.ts` rows, host fields, their tests and fixtures (never skip them). Ratchet: lower counts. | all above | `bun run test:guards`, `bun run docs:check` | M | d3, d4 |

Only d0 can start today. d1 is the real gate. d2 and d3 are plugin-shaped once d1 exists. d4 waits for w8. d6 is optional.

## Tests and guards

- Run only the golden tests for a result (AGENTS.md): `bun run golden --tier=fast`, then `--tier=live` and `--tier=app` for the packaged steps. During development run the scoped tests of the files that change.
- Keep the transition tables for the session, the consent destination (docs/DICTATION.md:140-148) and the engine (docs/DICTATION.md:101-104). Move them with the code. Do not rewrite them.
- New table: the session `+Revoke` and `+CaptureLost` events, and a stale event for an old `sessionId`.
- New guards in `tests/guards`: no `Host.ts` import under `packages/host/src/speech/` (d0); the plugin does not import the never-list modules (docs/PLUGIN_CAPABILITIES.md:156-168); wire strings keep one home (`SpeechEventKind`, `AiErrorCode`; AGENTS.md, "Shared constants"); the plugin is in `BUNDLED_MODULES`.
- Evidence gate: no guarded text changes in this plan. The engine `prompt` field carries user vocabulary, not a system prompt.
- Live proof: `scripts/CompiledDictationProof.ts` and `tests/api/SpeechLive.test.ts` stay as they are and run again after d3. `scripts/DictationLive.ts` runs again after d5.
- WebView2: a spec for the composer must run in the real shell. DOM tests cannot prove layout or the microphone permission (AGENTS.md, chrome geometry rule; the CDP route is blocked, see `WEBVIEW2_TESTS.md`).

## Packaged-app risks

| Risk | Rule | What to do |
|---|---|---|
| A new plugin module is not mounted in the bundle | docs/BUNDLE_CONTRACT.md:7 | Add `plugin-dictation` to `BUNDLED_MODULES` and to `config/plugins.desktop.yaml` in the same change. `tests/api/Modules.test.ts` checks. |
| Plugin options are copied by the loader | docs/BUNDLE_CONTRACT.md:8 | Pass the engine and the model library as `{ source: () => value }`. Today the host does this for `localTranscriber` (`Host.ts:1775`). |
| `WORKERS` row | docs/BUNDLE_CONTRACT.md:10 | The engine needs no row today: it is a child process, not a Worker. A w9 worker would add a new row (`plugin_host`) and `--registered-workers`. Do not add a speech row to `WORKERS`. |
| Child process starts a console window | docs/BUNDLE_CONTRACT.md:13 | `windowsHide: true` is set (`ChildEngine.ts:108`). Keep the spawn in core in d3. If it ever moves, the `spawnWindowsHide` ratchet must stay at its count. |
| Child environment | docs/BUNDLE_CONTRACT.md:13 | Keep `CHILD_ENV_KEYS` (`ChildEngine.ts:30`). Do not spread `process.env` in a plugin. |
| Native libraries | docs/BUNDLE_CONTRACT.md:14 | `transcribe.dll`, `koffi.node` and siblings stay plain files in `<resources>/speech-engine/<platform>-<arch>/` (`scripts/PackageEngine.ts`). A plugin must find them through the same helper and `AGENT_HARNESS_ENGINE_DIR`, with an error that names the path. Do not use `import.meta.dir`. |
| Existing URL lookup in the engine | docs/BUNDLE_CONTRACT.md:22 | `ChildEngine.ts` is one of the recorded `bundleUrlLookup` sites. A move must not add a second site. Lower the count if it is fixed. |
| Log file | docs/BUNDLE_CONTRACT.md:13 | Keep `<data>/speech/host.log`. A plugin gets the data folder through a seam, not a guessed path. |
| Windows update replaces engine files after quit | docs/DICTATION.md:224 | Open device gate. A move does not change it, but a plugin update must not replace the engine folder while a session runs. |
| macOS unsigned library | docs/DICTATION.md:223 | Open device gate. Same. |
| Proof in a bundle | docs/BUNDLE_CONTRACT.md:28-38, `bundle-safety` skill | Build to a temp folder, start with a minimal environment, run `scripts/CompiledDictationProof.ts --work <new folder> --sample <jfk.wav> --model <id>=<gguf>` for the script bundle and the compiled sidecar. Add the `--no-workers` style negative check only if a worker row is added. |

## Docs to update (when steps are built)

- docs/DICTATION.md: the architecture block, who owns each state, the plugin names of the methods.
- docs/PROTOCOL.md "Speech", docs/API_SERVER.md "Speech", docs/CLIENT_SDK.md, docs/CLI.md (aliases, deprecation).
- docs/PLUGINS.md: the new plugin row and the method seam (d1).
- docs/PLUGIN_CAPABILITIES.md: the new capability for methods; fix line 144 (the `isolation` field is in the schema but refused); the `native:microphone` row when d4 lands.
- docs/specs/2026-12-18-plugin-native-bridge-spec.md: stream support and the audio row (before d4).
- docs/specs/2026-12-18-plugin-worker-isolation-spec.md: binary and stream rules (before d6).
- docs/APP.md: "Dictation in the app" and "Native microphone capture".
- docs/COMPILED_BUILD.md: "The bundled speech engine" if the engine finder moves.
- docs/HOST.md: `localTranscriber` and `speech` options (lines 47-48).
- docs/specs/PROTOCOL_CATALOGUE.md: the method names.
- docs/GOLDEN.md: any new golden step.
- Owner: add this page to the index in `docs/specs/README.md`. This task did not edit it.

## Risks

1. **A private route.** Moving methods without d1 creates a second API path. Do not do it.
2. **A hot path through a plugin.** `speech.audio` is 10 requests per second, with an ack rule that means "queued" (docs/DICTATION.md:29). Extra hops add latency to a feature whose speed work is documented (docs/specs/reports/2026-12-17-dictation-speed-report.md).
3. **Wire stability.** The speech methods are public: the REST routes, the SDK and the CLI use them. Add-only aliases are needed for at least one contract version.
4. **Consent migration.** The destination rule is a privacy control (audio leaves the device only with consent). A migration that loses a grant is safe. One that keeps a grant that was withdrawn is not. Test both.
5. **A grant is a promise in process.** For a bundled plugin, `network`, `fs` and `native` are not enforced (docs/PLUGIN_CAPABILITIES.md:109). Say so in the docs. Do not claim a boundary.
6. **Unproven base.** Many device gates are open (docs/DICTATION.md:214-226). A move on top of them hides which change broke what.
7. **Two owners of the microphone.** During d4 the page and the plugin could both open capture. One owner at a time: the capture machine in the table above.

## Out of scope

- Making the composer button, Settings > Voice or the chord a plugin.
- A new transcription engine or model.
- Streaming transcription in the engine (not used today, docs/DICTATION.md:136).
- AI cleanup of a transcript (needs a benchmark report first, docs/DICTATION.md:106).
- Tablet and mobile layout.
- Signing and a marketplace for dictation plugins.
- Moving `transcribe_cpp` or the `LocalTranscriber` port out of core.

## Open questions

| # | Question | Recommended default |
|---|---|---|
| 1 | Should dictation migrate at all? | No, not now. Keep it in core. Do d0 only. Revisit after d1, w8 and the device gates. |
| 2 | Who builds the plugin method seam (d1)? Is it a new step in the capabilities plan? | Yes: add it as step w11 of the plan, owned there. Use a small plugin as its first user, not dictation. |
| 3 | Name of the capability for methods? | `contribute_methods`, scoped by method name (`contribute_methods:<method>`), parsed by `parseCapability`. |
| 4 | Does a plugin method need its own scope, or reuse `speech:read` and `speech:write`? | Its own scope family `plugin:<id>:read` and `:write`. A plugin may not mint a core scope. |
| 5 | Does the engine child process move? | No. The host owns the spawn. The plugin reaches it through `localTranscriber`. |
| 6 | Is native capture worth the bridge? | Only as the last step (d4). Web capture works on Windows and macOS. Native is a Linux fallback. Do not build the bridge stream for dictation alone. |
| 7 | How do native frames reach the host: through the page or direct shell to host? | Through the page, as today. The bridge checks the grant and opens the channel. Decide in the bridge spec. |
| 8 | Where do app preferences go: stay in browser storage or move to a host setting? | Stay. Moving them is a separate settings-ladder change with no plugin gain. |
| 9 | Plugin name and package? | `plugin-dictation`, id `dictation`, routes `plugin.dictation.<method>`. |
| 10 | Keep the old `speech.*` names? | Yes, as aliases for one contract version, then remove in d7 with their tests. |
| 11 | Should a `marketplace` dictation plugin ever be allowed? | No for now. It would need w9 and a host-owned engine call. Revisit after d6 is justified by a real third-party need. |
