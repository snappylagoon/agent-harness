# Migrate dictation toward a plugin: what can move, what is blocked

Status: d0 built 2026-12-18 (the `SpeechPort` rename, Host.ts imports the speech code through methods/Speech.ts, the speech boundary guard, one DICTATION.md paragraph); d1 to d7 stay deferred

This is the last candidate of the plugin migration list. It is the hardest one. This page is candid: most of dictation cannot move today. It says which parts can move, which wait for the native bridge, which wait for `isolation: worker`, and which wait for a seam that no plan has yet.

Update note (2026-12-18). The plan was first written against an older tree. It is now re-checked against the code after two changes. (1) The plugin foundation fixes f0 to f10 are merged ([foundation plan](2026-12-18-plugin-foundation-fixes-plan.md)). (2) Dictation was reworked: six catalogue models, per-model downloads, session options, adaptive VAD, early transcription, partial drafts, warm start, a host log, a backpressure rule. Every `file:line` cite below was read again on this date. The recommendation does not change.

## Goal

Decide if dictation (speech capture and transcription) should become a plugin on the plugin seams ([plugin capabilities plan](2026-12-17-plugin-capabilities-plan.md), [docs/PLUGIN_CAPABILITIES.md](../PLUGIN_CAPABILITIES.md)). If yes, set the order. Say what the move would prove.

## Answer in short

- Do not migrate dictation now. Keep it in core.
- One part is already a plugin: the `local` provider (see "What exists today").
- Four blockers stop the rest, and none is built. Two are in the capabilities plan: the native bridge (w8) and worker isolation (w9). Two are in no plan: a seam for plugin protocol methods and streams, and a seam for plugin-owned settings pages.
- The foundation fixes help only a little. They add audit, trust and capability rules. They add no method seam, no settings seam, no bridge and no worker.
- Build now: d0 only (the core boundary clean-up). Everything else is deferred (see the last section).

## What the foundation fixes change for this plan

- f1 (`plugin.audit` scope, `plugins.audit.list`): a bundled plugin could publish audit facts that an operator reads. Useful later.
- f2 (one capability rule): a dictation plugin must list its capabilities explicitly. `Local.ts` now says `capabilities: []`.
- f5 (`plugin.<id>.changed` refreshes the app): wakes the plugins, tools and skills lists only, not `speech.status`.
- f6 (trust from the row source): confirms that a `marketplace` plugin cannot hold `native`, `network` or `fs`.
- f0, f3, f4, f7, f8, f10: no effect on dictation. No blocker is removed.

Not built, and still the blockers: plugin methods and streams (no plan row), plugin settings pages (no plan row), the native bridge w8 (spec only), worker isolation w9 (spec only; `WORKER_ISOLATION_BUILT = false`, `packages/kernel/src/Config.ts:12`).

## What exists today

### Host

- The speech code is `packages/host/src/speech/` (19 files, 2523 lines). `SpeechService.ts` (550 lines) holds the session, the phrase cutter, the audio queue and the follow stream. It has no host handle. Its options (`SpeechServiceOptions`, `SpeechService.ts:42-62`) are: `transcribe(wav, language, model, signal, hints)`, and optional `vad`, `backlog`, `log`, `now`, `partialEveryMs`, `onPhraseTiming`. The older plan said "one function"; that is no longer true, but the options are still plain data and functions.
- Every file in `speech/` imports only `node:*`, a sibling file, or the public entry `@agent-harness/core`. No file imports `Host.ts`, `../` or another package (checked by `grep` on 2026-12-18). So the boundary inside `speech/` is already clean. What is not clean is the code around it (see d0).
- Three pure reducers live in `speech/`: the session machine `reduceSession` (`SessionState.ts:36-55`, table at `SessionState.ts:3-9`), early transcription `reduceEarly` (`EarlyTranscription.ts`) and partial drafts `reducePartial` (`PartialTranscription.ts`). A fourth, `reduceDownload`, is in `ModelDownloadState.ts`.
- The catalogue of six local models lives in core (`packages/core/src/SpeechCatalogue.ts`). `speech/Catalogue.ts` re-exports it and adds only `ENGINE_TARGETS`. `ModelLibrary.ts` holds one download machine (`ModelManager`) per model.
- Nine methods are in `packages/protocol/src/methods/Speech.ts:102-240`: `speech.status`, `download`, `download_cancel`, `model_remove`, `start`, `audio`, `consent`, `stop`, `follow`. `speech.audio` and `speech.follow` are WebSocket only (`Speech.ts:178`, `Speech.ts:225`). `speech.start` takes the session options `vad`, `early`, `use_gpu`, `keep_loaded_s`, `fillers`, `vocabulary` (`Speech.ts:155-170`). The scopes are `speech:read` and `speech:write` (`packages/protocol/src/Scopes.ts:55-56`; rows at `Scopes.ts:106-107`).
- The API binds each method by name in `apps/agent-harness-api/src/Bindings.ts:690-729`. The host exposes them as fixed `IHost` methods (`packages/host/src/Host.ts:1234-1254`) and builds one `SpeechState` on first use (`Host.ts:3673-3682`). `SpeechState` is in `packages/host/src/methods/Speech.ts` (class at about line 99). It takes `SpeechOptions` and `SpeechDeps` (`transcriber`, `transcribe`).
- The `local` provider is already a bundled plugin: `packages/plugin-providers/src/Local.ts:16-28` serves protocol `transcribe_cpp`. It reads the engine from the kernel service `localTranscriber`. The host mounts that seam from its option (`Host.ts:1778`, option at `Host.ts:525`). The row is in `config/plugins.yaml:58-59`.
- The engine is a supervised Bun child, not a Bun Worker. `ChildEngine` starts it with `Bun.spawn` and `windowsHide: true` (`packages/host/src/speech/ChildEngine.ts:108`) and a four-key environment (`CHILD_ENV_KEYS`, `ChildEngine.ts:31`). In a compiled program the child is the program itself with `BUN_BE_BUN=1` (`ChildEngine.ts:218`, `ChildEngine.ts:281`). The packaged engine folder holds `worker.js` (`ChildEngine.ts:219`) and native libraries as plain files (docs/COMPILED_BUILD.md, "The bundled speech engine"). `ChildEngine.ts:48` still has a `new URL(..., import.meta.url)` lookup for the development worker.
- `WORKERS` has two rows only: `extractor` and `grep` (`packages/core/src/Workers.ts:9`, `Workers.ts:23-24`). There is no speech row. The engine is not a `WORKERS` worker.
- The ratchet records one URL lookup in the engine code (`tests/guards/ratchet-exceptions.json:127-132`, rule `bundleUrlLookup`, `ChildEngine.ts` count 1). The `spawnWindowsHide` ratchet records only `BunPtyDriver.ts`: `ChildEngine` passes `windowsHide`, so it is not a recorded site.
- Remote transcription needs no speech code. A provider of protocol `openai` with another host's `/api/v1/ai` as `base_url` is enough (docs/DICTATION.md:150-157). `tests/api/SpeechRemote.test.ts` (`describe` at line 107) proves it with two hosts in one process.
- Consent is a per-address file `<dataDir>/speech/consent.json` (`packages/host/src/speech/Consent.ts:5-13`). It is wired in `methods/Speech.ts` (`SpeechOptions.dataDir`, line 30). The destination table is in docs/DICTATION.md:142-146.
- The host log is `<data>/speech/host.log`. The writer is `speechLog` in `methods/Speech.ts:81-92`. The rule is in docs/BUNDLE_CONTRACT.md rule 4 (line 13).

### Settings

- There is no host setting for dictation in the settings ladder. The words "setting `dictation.model`", `dictation.vad` and `dictation.early` in docs/DICTATION.md and in code comments name app preferences.
- The preferences are in browser storage: key `agent-harness-app.voice` (`apps/agent-harness-app/src/features/dictation/VoicePrefs.ts:30`). They are `language`, `deviceId`, `shortcutMode`, `model`, `liveText`, `vad`, `early` (`VoicePrefs.ts:14-25`; defaults at line 28). They go to the host as `speech.start` options.
- The "capability toggle" is not a switch. It is a pure platform decision, `decideDictationCapability` (`.../dictation/Capability.ts:48-56`). It answers Web, Native or Unavailable. Do not confuse it with a plugin capability.

### App and shell

- The composer button is a pure state (`ButtonState.ts:1-12`, `decideDictationButton` at `ButtonState.ts:60`). The controller and reducer are `DictationController.ts` and `DictationState.ts`. The sender is `FrameSender.ts` (docs/DICTATION.md:38). Live insertion, the commit target and the interim pill are app-only (`Commit.ts`, `CommitTarget.ts`, `InterimPill.tsx`).
- Capture has two sources. Web capture is first choice (`Capability.ts:52`). Native capture is the fallback when web media is not reliable (`Capability.ts:53`), for example Linux without media streams.
- Native capture is Rust code: `apps/agent-harness-app/src-tauri/src/audio_capture.rs` (431 lines, cpal). It has three Tauri commands: `dictation_native_available`, `dictation_capture_start`, `dictation_capture_stop` (registered at `src-tauri/src/lib.rs:324`). Frames flow to the page on a Tauri `Channel` (`NativeAudioSource.ts:3`, `NativeAudioSource.ts:98`). The page calls them with a raw `invoke` (`NativeAudioSource.ts:35`, `:98`, `:114`).
- The OS microphone permission code is in `audio_capture.rs` and `lib.rs:327-329` (`install_main_webview_permissions`, `enable_media_stream`). See docs/APP.md, "Native microphone capture" (line 895 onward).

### What the plugin seams give today

- Registries: `models`, `providers`, `harnesses`, `tools`, `skills`, `prompts`, `commands`, `ui`, `agents`, `projectTypes`, `hooks`, `turnTools` (`packages/kernel/src/Services.ts:37`). There is no registry for protocol methods, WebSocket requests or streams. No `plugin.<id>.<method>` route exists. The only `plugin.<id>.` name today is the event namespace (docs/PLUGIN_CAPABILITIES.md, "Events (w5)", line 147 onward).
- Capabilities (docs/PLUGIN_CAPABILITIES.md, "Capabilities", line 11 onward): contribute (tools, skills, agents, commands, ui, prompts), hooks and turn tools, data, files, vectors, events, host (`native`, `network`, `fs`, `secrets`, `mcp_servers`), replace. There is no `contribute_providers` and no `contribute_methods`.
- `ctx.data` gives durable collections, with a public REST and WebSocket API per collection (docs/PLUGINS.md:43).
- `ctx.pluginEvents` publishes `plugin.<own id>.**` and subscribes by granted topic (docs/PLUGIN_CAPABILITIES.md:147-153). The audit trail is `plugin.audit` (`config:admin`), read by `plugins.audit.list` (docs/PLUGIN_CAPABILITIES.md:237).
- UI contributions are declared in fixed slots (docs/PLUGINS.md:376-396). A block `source` may name only the read-only methods in `UI_DATA_METHODS` (`packages/protocol/src/wire/Ui.ts:296`). Speech methods are not in that list. Since contract 5 a `module` kind (code module) exists, and contract 6 gives a module `api.composer` for the slot `chat.composer`. This plan did not test whether a module could host the dictation controller. The UI stays core (see "Out of scope").
- Native bridge: spec only. `native:<cap>` parses and the tier table refuses it for `marketplace` and `self_edited`. No Rust code exists (docs/PLUGIN_CAPABILITIES.md:212-216; [native bridge spec](2026-12-18-plugin-native-bridge-spec.md):3).
- Worker isolation: spec only. The `isolation` field is in the config schema, and a `worker` row is refused with `WORKER_ISOLATION_NOT_BUILT_MESSAGE` (`packages/kernel/src/Config.ts:12-15`; docs/PLUGIN_CAPABILITIES.md:143-145; [worker spec](2026-12-18-plugin-worker-isolation-spec.md):3). The old drift note about line 144 is fixed by f10: it is gone.

## Design

### Piece by piece

Column key: **Core** stays in core. **Now** can move now. **Bridge** needs `plugin_native_call` (w8). **Worker** needs `isolation: worker` (w9). **Seam** needs a seam that does not exist and is in no plan.

| Piece | Verdict | Reason |
|---|---|---|
| `local` provider, `transcribe_cpp` protocol | Already a plugin | `Local.ts:16-28`. Nothing to do. |
| `TranscribeCppBinding` and the `LocalTranscriber` port | Core | The port keeps core browser-safe (docs/DICTATION.md:61). It is a host seam, not a plugin. |
| `ChildEngine`, `DriverTranscriber`, `EngineWorker`, engine folder | Core | The engine is a child process. A plugin in a Worker cannot spawn one (worker spec:83). A bundled in-process plugin could, but the spawn rules (hidden window, minimal env, log file) are host-owned (docs/BUNDLE_CONTRACT.md:13). Keep one owner. Not a Worker row. |
| `SpeechService`, `Vad`, `SessionState`, `EarlyTranscription`, `PartialTranscription`, `TextCleanup` | Seam | Pure logic with injected options (`SpeechService.ts:42-62`). It could live in a bundled plugin in process. It has no home until plugin methods exist. This is not "Now": the old verdict was wrong to say so. |
| `ModelLibrary`, `ModelManager`, `ModelDownloadState`, downloads | Seam | Files under the data folder and HTTP downloads from Hugging Face, six models. A bundled plugin could own them. `network` is not enforced in process, so a grant is a promise only. The wire methods need the seam. |
| Consent store | Seam, then a migration | A `ctx.data` collection fits (`data:dictation_consent`). Today a JSON file. A move changes storage and needs a migration step. It moves with its methods, not alone. |
| `speech.status`, `download`, `download_cancel`, `model_remove`, `consent`, `start`, `stop` | Seam | No plugin method route exists. They are fixed in `Speech.ts:102-240`, in the generated OpenAPI file, the SDK and the CLI. |
| `speech.audio` (WebSocket request, 10 per second) and `speech.follow` (stream) | Seam, and hot path | Same gap, plus stream and ack semantics (docs/DICTATION.md:27-36). A worker RPC would add one more hop per frame. Not a good first move. |
| Scopes `speech:read`, `speech:write` | Seam | The scope table is core (`Scopes.ts:55-56`). A plugin method needs a scope rule. |
| Session events (`partial`, `phrase`, `final`, `empty`, `error`, `ended`) | Core now | They go on the `speech.follow` stream with a per-session cursor, not on the bus. `plugin.dictation.**` bus events can carry audit facts (session started, failed), not the stream. |
| Settings > Voice and `VoicePrefs` | Core | App-local storage, no host setting to move. A plugin `settings.tab` slot is declarative data only. Voice needs a device picker, download progress and a live model table (docs/DICTATION.md:188). It cannot be built from read-only `source` methods. No plugin settings seam exists. |
| Composer button, controller, `FrameSender`, `WebAudioSource`, chord | Core | The controller owns insertion into the draft. A UI module exists (contract 5), but it is not proven for this. |
| Web audio capture, OS permission code, remote host-to-host path | Core | Page code, shell startup code and a provider row. A plugin adds nothing. |
| Native audio capture (`audio_capture.rs`, cpal) | Bridge | Only the shell can open the device. It needs `native:microphone` on the fixed allow-list. See "What the bridge must offer". |
| Engine isolation for a third-party dictation plugin | Worker | Only if a `marketplace` plugin should own the engine or the downloads. Not needed for a `bundled` plugin. |

Result: no piece can move now. The provider already moved. The rest needs a method seam first. The rework (three reducers, six models) made the move bigger than the first plan said.
### Capabilities the plugin would declare

A bundled plugin `plugin-dictation` (name open) would list these explicitly (the f2 rule): `data:dictation_consent` and `events_publish` (enforced); `network:huggingface.co` and `fs:<data>/speech:write` (declared only: a promise in process); `native:microphone` (spec only). No capability exists to register a method, a stream or a settings page: that is the gap. A bundled plugin gets its grants automatically (docs/PLUGIN_CAPABILITIES.md:7). A `marketplace` copy would be refused for `network`, `fs` and `native` until w9 (tier table, lines 51-53).

### The dictation session machine

The host owns the session (`SessionState.ts`). In a plugin the owner changes by state. The table keeps the existing transitions and adds plugin-era events, marked `+`.

States: `Idle`, `Listening`, `Stopping`, `Error` (`SessionState.ts:14`). One session at a time. `busy` is a refusal, not a transition (`SessionState.ts:11`).

| From | Event | To | Effect | Owner |
|---|---|---|---|---|
| `Idle` | `Start` | `Listening` | Open queue, VAD, warm the engine in the background | Session service |
| `Idle` | `Stop`, `Cancel`, `Fail`, `Done`, `Clear` | `Idle` | None | Session service |
| `Listening` | `Start` | `Listening` | Refuse `speech_session_busy` | Session service |
| `Listening` | `Stop` | `Stopping` | Flush the open phrase | Session service |
| `Listening`, `Stopping` | `Cancel` | `Idle` | Drop the queue | Session service |
| `Listening`, `Stopping` | `Fail` | `Error` | Log one line, emit `error` | Session service |
| `Listening`, `Stopping` | `+Revoke` (a grant is revoked, or the plugin unmounts or is killed) | `Idle` | As `Cancel`; stop the capture; audit fact | Host raises it; plugin handles it |
| `Listening` | `+CaptureLost` (the bridge says the device is gone) | `Error` (`device_lost`) | Emit `error` | Bridge reports; plugin owns the state |
| `Stopping` | `Done` | `Idle` | Emit `final`, `ended` | Session service |
| `Error` | `Start` | `Listening` | Error never blocks the next start | Session service |
| `Error` | `Clear` | `Idle` | None | Session service |
| any | event for another `sessionId` | unchanged | Stale: dropped (`SessionState.ts:38`) | Session service |

Machines stay separate. Each has one owner. None shares a flag with another.

| Machine | Owner | Where it lives |
|---|---|---|
| Host session (above) | Session service | `SessionState.ts` |
| Early transcription of the open phrase | Session service | `EarlyTranscription.ts` (pure) |
| Partial drafts of the open phrase | Session service | `PartialTranscription.ts` (pure) |
| Model download, one per model | `ModelManager` | `ModelDownloadState.ts` |
| Engine load and run (docs/DICTATION.md:101-104) | `DriverTranscriber` in core | Host process |
| Client recording (`DictationState`, `FrameSender`, `ButtonState`) | App | Page |
| Capture source: `Closed`, `Opening`, `Open`, `Lost` (new, for the bridge) | Shell, behind `plugin_native_call` | Shell |

### What the native bridge must offer

The bridge spec has a call flow for one request and one reply (spec:27-41). Dictation needs more. Gaps, in order of weight:

1. **A stream.** Capture sends 10 frames per second for minutes. `plugin_native_call` is request and reply. It needs an open call that returns a channel, with the call-flow checks at open and cancel on revoke (spec:43-48).
2. **A capability entry.** `native:microphone`, payload `{ device_id?, sample_rate, channels }`, scope the whole plugin, consent by the shell, risk high, audit `native_mic_opened` and `native_mic_closed`. The spec table (spec:18-25) has no audio row.
3. **Device facts and error kinds.** `available` and a device list (today `dictation_native_available`, `NativeAudioSource.ts:33-35`). The capture errors (`NativeMessageKind.Error` with `error_kind`) must map to bridge errors and `capability_denied`.
4. **Cancel on stop.** Stop closes the device in the same turn of the event loop. A late frame is dropped (spec:47).
5. **Who calls.** The page uses a raw `invoke` today; the bridge rule forbids it (spec:13). Open question at spec:72. The simplest shape keeps capture in the page, with the grant check in the shell. Decide before d4.

Until these exist, native capture stays core code with a raw command. It is the documented fallback only; web capture covers Windows and macOS.

### What worker isolation must offer

For a bundled dictation plugin: nothing. Worker isolation is a barrier against hostile third-party code (worker spec:7-9). Dictation is a first-party feature.

If a third-party dictation plugin should ever hold `network` or `native`, the worker mode must offer these, which its spec does not yet have:

1. A host-owned engine call: the worker cannot spawn (worker spec:83), so it asks the host, which calls the `LocalTranscriber` seam.
2. Binary transfer rules: a phrase WAV is up to about 960 KB. A copy per phrase is fine, a copy per frame is not (worker spec:35 says nothing on `ArrayBuffer`).
3. No double RPC hop on frames: the session service stays in the host, or the worker is not used here.
4. A stream request type (the four messages in worker spec:41-46 have none).
5. A restart rule: a worker that dies in `Listening` gives `Error` with `speech_engine_failed` (worker spec:58-65).

## Recommendation

Do not migrate dictation now. Reasons:

1. The seam that would let the wire methods move (plugin methods and streams) does not exist and is in no plan. Migrating around it would mean a second, private route to the API. That breaks the plan rule of "same seams as core".
2. The valuable parts to isolate (native capture, engine) cannot move: capture waits for a bridge with a stream, and the engine is a host-owned child process.
3. The part that is plugin-shaped already is one. What is left is bookkeeping (consent, model table) with little proof value, and session logic that has grown (three reducers) and changes often.
4. The packaged-app risk and proof cost are high: a real engine, a real model, a bundle build (docs/BUNDLE_CONTRACT.md:28-38). Device gates are still open (docs/DICTATION.md:214-227), including the new faster-dictation gates. Do not move code that is not yet proven on devices.
5. Computer use is the better proof of w8 and w9. Dictation is a worse first user: it needs a stream, a hot path and an engine.

When to revisit: all of these true. (a) A plugin methods and streams seam is built and proved by a smaller plugin. (b) w8 is built with a stream and proved by computer use. (c) The device gates in docs/DICTATION.md:214-227 are closed. Then do d2, d3, d4 in that order.

## Steps

Size: S is under 1 day, M is 1 to 3 days, L is more. Blocked steps are marked **BLOCKED**. Only d0 is scheduled.

| Step | Behaviour | Packages | Tests | Size | Depends on |
|---|---|---|---|---|---|
| d0 | Make the host-side boundary of dictation explicit. `speech/` already imports only core and siblings, so the work is outside it: one named port (`SpeechPort`, the renamed `SpeechDeps`) and one adapter file (`methods/Speech.ts`). `Host.ts` stops importing `./speech/*`. A guard keeps both rules. No behaviour change. See "Scope for the implementation swarm". | `host`, tests | One guard test; existing `tests/host/Speech*.test.ts` unchanged | S | none |
| d1 | Spec first, then build: a plugin method seam. A plugin registers a method `plugin.<id>.<method>` with a zod schema, a scope, REST and WebSocket request routes, and an optional stream. Gated by a new capability (name open: `contribute_methods`). Appears in OpenAPI and the SDK. Audited. Not about dictation: use a small plugin as the first user. | `kernel`, `protocol`, `host`, `core` | Registry gate table (`capability_denied`), generated-OpenAPI test, stream replay and cursor table, unmount removes the route, a guard against method names outside `plugin.<id>.` | L | w1 (built). **DEFERRED**: in no plan |
| d2 | Move model management into a bundled plugin: `plugin.dictation.models_status`, `download`, `download_cancel`, `model_remove`, `consent` (old `speech.*` names stay as aliases for one contract version). Consent moves to `ctx.data`, with a migration from `consent.json`. | `plugin-dictation` (new), `host`, `protocol`, `app` | Table tests for consent and download states (reuse `SpeechConsent`, `SpeechModel`, `SpeechLibrary` tests), migration test, `tests/api/SpeechCatalogueFiles.test.ts` | M | d0, d1. **BLOCKED** on d1 |
| d3 | Move the session service and its methods into the plugin: `start`, `audio`, `stop`, `follow`, with the session table and `+Revoke`. Engine stays behind the `localTranscriber` seam. | `plugin-dictation`, `host`, `protocol` | `SpeechSession`, `SpeechPartial`, `SpeechEarly`, `SpeechReplay`, `SpeechWiring` reused; new table for `+Revoke` and unmount in `Listening`; `tests/api/SpeechRemote.test.ts` unchanged | L | d2. **BLOCKED** on d1 and on a stream and request type in d1 |
| d4 | Native capture through the bridge: allow-list row `native:microphone` with a stream, `audio_capture.rs` moved behind `plugin_native_call`, the page no longer calls the raw commands. | `src-tauri`, `protocol`, `app`, `plugin-dictation` | Rust unit tests for the pure `Pipeline` (exist), bridge call-flow table, revoke-while-open test, a device gate on Windows, macOS and Linux | L | w8 built with a stream. **BLOCKED** on w8 (spec only) |
| d5 | Settings > Voice and the composer button read plugin methods. UI stays core. The `UI_DATA_METHODS` list does not grow. | `app` | `tests/app` dictation tests, WebView2 pass for composer | M | d2, d3. **BLOCKED**; also needs a plugin settings seam if Voice is to be declared |
| d6 | Only if a third-party dictation plugin is wanted: the policy part in an `isolation: worker` plugin that calls the host for the engine. | `kernel`, `host` | Worker proof of w9 plus a transcription call across it | L | w9. **BLOCKED** on w9 (spec only) |
| d7 | Delete the core code that moved: `Speech.ts` methods, `Bindings.ts` rows, host fields, their tests and fixtures (never skip them). Ratchet: lower counts. | all above | `bun run test:guards`, `bun run docs:check` | M | d3, d4 |

## Tests and guards

- Run only the golden tests for a result (AGENTS.md): `bun run golden --tier=fast`, then `--tier=live` and `--tier=app` for the packaged steps. During development run the scoped tests of the files that change.
- Keep the transition tables (session, consent destination docs/DICTATION.md:142-146, engine docs/DICTATION.md:101-104) and move them with the code. After d3, add a table for `+Revoke`, `+CaptureLost` and a stale `sessionId`.
- New guards in `tests/guards`: the speech boundary guard (d0, scheduled); later, the plugin does not import the never-list modules (docs/PLUGIN_CAPABILITIES.md:198-210); wire strings keep one home (`SpeechEventKind`, `AiErrorCode`; AGENTS.md, "Shared constants"); the plugin is in `BUNDLED_MODULES`.
- Live proof: `scripts/CompiledDictationProof.ts` and `tests/api/SpeechLive.test.ts` run again after d3; `scripts/DictationLive.ts` after d5. A composer spec must run in the real shell (`WEBVIEW2_TESTS.md`). No guarded text changes (the engine `prompt` field is user vocabulary).

## Packaged-app risks

| Risk | Rule | What to do |
|---|---|---|
| A new plugin module is not mounted in the bundle | docs/BUNDLE_CONTRACT.md:7 | Add `plugin-dictation` to `BUNDLED_MODULES` and to `config/plugins.desktop.yaml` in the same change. `tests/api/Modules.test.ts` checks. |
| Plugin options are copied by the loader | docs/BUNDLE_CONTRACT.md:8 | Pass the engine and the model library as `{ source: () => value }`. Today the host does this for `localTranscriber` (`Host.ts:1778`). |
| `WORKERS` row | docs/BUNDLE_CONTRACT.md:10 | The engine needs no row: it is a child process. A w9 worker would add a new row and `--registered-workers`. Do not add a speech row to `WORKERS`. |
| Child process starts a console window | docs/BUNDLE_CONTRACT.md:13 | `windowsHide: true` is set (`ChildEngine.ts:108`). Keep the spawn in core. A new spawn without `windowsHide` in `packages/host/src` fails the `spawnWindowsHide` ratchet (it now records only `BunPtyDriver.ts`). |
| Child environment | docs/BUNDLE_CONTRACT.md:13 | Keep `CHILD_ENV_KEYS` (`ChildEngine.ts:31`). Do not spread `process.env` in a plugin. |
| Native libraries | docs/BUNDLE_CONTRACT.md:14 | Plain files in `<resources>/speech-engine/<platform>-<arch>/` (`scripts/PackageEngine.ts`), found through `AGENT_HARNESS_ENGINE_DIR` (`ChildEngine.ts:216`). Do not use `import.meta.dir`. |
| Existing URL lookup in the engine | docs/BUNDLE_CONTRACT.md:22 | One recorded `bundleUrlLookup` site (`ChildEngine.ts:48`). A move must not add a second. |
| Log file | docs/BUNDLE_CONTRACT.md:13 | Keep `<data>/speech/host.log`. A plugin gets the data folder through a seam. |
| Proof in a bundle | docs/BUNDLE_CONTRACT.md:28-38 | Run `scripts/CompiledDictationProof.ts` for the script bundle and the compiled sidecar. Open device gates: docs/DICTATION.md:223-224. |

## Docs to update (when steps are built)

- d0 (scheduled): `docs/DICTATION.md`, section "Architecture": one short paragraph on the code boundary (see the last section).
- Later steps: docs/DICTATION.md, PROTOCOL.md, API_SERVER.md, CLIENT_SDK.md, CLI.md, PLUGINS.md, PLUGIN_CAPABILITIES.md, APP.md, HOST.md (lines 47-48), the bridge and worker specs, PROTOCOL_CATALOGUE.md, GOLDEN.md.
- Owner: add this page to the index in `docs/specs/README.md` if it is not there. This task did not edit it.

## Risks

1. **A private route.** Moving methods without d1 creates a second API path. Do not do it.
2. **A hot path through a plugin.** `speech.audio` is 10 requests per second, with an ack rule that means "queued" (docs/DICTATION.md:29). Extra hops add latency to a feature whose speed work is documented ([speed report](reports/2026-12-17-dictation-speed-report.md)).
3. **Wire stability and consent.** The speech methods are public: add-only aliases for one contract version. A consent migration that keeps a withdrawn grant is unsafe; test both ways.
4. **A grant is a promise in process.** For a bundled plugin, `network`, `fs` and `native` are not enforced (docs/PLUGIN_CAPABILITIES.md:135-141). Say so in the docs. Do not claim a boundary.
5. **Unproven base.** Many device gates are open (docs/DICTATION.md:214-227). A move on top of them hides which change broke what.
6. **Two owners of the microphone, and a moving target.** During d4 the page and the plugin could both open capture. Dictation also changed a lot recently, so a migration branch would conflict with that work.

## Out of scope

The composer button, Settings > Voice and the chord as plugins. A new engine or model. Engine streaming (docs/DICTATION.md:136). AI cleanup of a transcript (needs a benchmark report first, docs/DICTATION.md:106). Tablet and mobile layout. Signing and a marketplace for dictation plugins. Moving `transcribe_cpp` or the `LocalTranscriber` port out of core.

## Open questions

| # | Question | Recommended default |
|---|---|---|
| 1 | Should dictation migrate at all? | No, not now. Keep it in core. Do d0 only. Revisit after d1, w8 and the device gates. |
| 2 | Who builds the plugin method seam (d1)? | A new step in the capabilities plan, with a small plugin as first user. Not yet written. |
| 3 | Does the engine child process move? | No. The host owns the spawn. A plugin reaches it through `localTranscriber`. |
| 4 | Is native capture worth the bridge? | Only as the last step (d4). Do not build the bridge stream for dictation alone. |
| 5 | Where do app preferences go? | Stay in browser storage. Moving them has no plugin gain. |
| 6 | Names (open) | Plugin `plugin-dictation`, routes `plugin.dictation.<method>`, capability `contribute_methods`, scopes `plugin:<id>:read` and `:write`; old `speech.*` names stay as aliases for one contract version. |
| 7 | A `marketplace` dictation plugin? | No for now. It would need w9 and a host-owned engine call. |

## Scope for the implementation swarm

### Build now

Only **d0**. No other step is built. d0 changes no behaviour and no wire shape.

Why d0 is smaller than the first plan said: `packages/host/src/speech/` already depends only on `node:*`, its own files and `@agent-harness/core`. The first plan wanted a new `SpeechHost` options object. The code already has the narrow port: `SpeechServiceOptions` (`SpeechService.ts:42-62`) and `SpeechDeps` (`methods/Speech.ts`, `transcriber` and `transcribe`). The real leaks are two:

1. `packages/host/src/Host.ts:47-49` imports `SpeechError`, `ModelStatus` and `SpeechStreamItem` from `./speech/*`, past the adapter file `methods/Speech.ts`.
2. Nothing stops a new import from `speech/` into `Host.ts`, `methods/` or another package, or a new deep import of `speech/` from outside.

### What d0 does

- In `packages/host/src/methods/Speech.ts`: rename the type `SpeechDeps` to `SpeechPort` (the one narrow port: `transcriber`, `transcribe`) and give it a short doc comment that says the speech code sees the host only through it. Re-export `SpeechError`, `ModelStatus` and `SpeechStreamItem` from this file (it already imports all three).
- In `packages/host/src/Host.ts`: delete the three imports at lines 47-49 and take those names from `./methods/Speech` (line 45 already imports from it). The `new SpeechState(...)` call at `Host.ts:3677` stays as it is.
- Add `tests/guards/SpeechBoundary.test.ts` (new, see below).
- In `docs/DICTATION.md`, section "Architecture" (line 5 onward): add one short paragraph. The paragraph says: the speech code in `packages/host/src/speech/` imports only core and itself; the host reaches it through `methods/Speech.ts` and the package index; a guard keeps both.
- Deleted: three import lines in `Host.ts` and the name `SpeechDeps`. Moved: nothing. `packages/host/src/index.ts` keeps its re-exports (it is the public entry). `scripts/PackageEngine.ts` and `scripts/SpeechReplay.ts` import `speech/` by path; the guard does not scan `scripts/`, so they stay.

### Files d0 owns

- `packages/host/src/methods/Speech.ts` (edit)
- `packages/host/src/Host.ts` (edit, imports only)
- `tests/guards/SpeechBoundary.test.ts` (new)
- `docs/DICTATION.md` (one paragraph)
- This page: change the Status line to say what was built, when d0 merges.

No other file. No change to `packages/host/src/speech/*`, `Bindings.ts`, protocol files, the app or `ratchet-exceptions.json`.

### The minimal test

One new file, `tests/guards/SpeechBoundary.test.ts`. It uses `sourceFiles()` from `tests/guards/SourceScan.ts` (it scans `{packages,apps}/*/src/**/*.ts`). Two tests:

| Test | Rule |
|---|---|
| speech imports | Each file under `packages/host/src/speech/` has only import specifiers that are `node:*`, start with `./`, or equal `@agent-harness/core`. |
| speech reach | A file outside `packages/host/src/speech/` imports a path that contains `/speech/` only if it is `packages/host/src/methods/Speech.ts` or `packages/host/src/index.ts`. |

Run only this file and the speech wiring tests: `bun test tests/guards/SpeechBoundary.test.ts tests/host/SpeechWiring.test.ts`. Do not run the full suite. A person runs `bun run golden --tier=fast` to report the result (AGENTS.md).

### What a verifier checks by grep

- `grep -rn "from \"\.\./\|from '\.\./" packages/host/src/speech` returns nothing.
- `grep -rn "from \"[^\"]*speech/" packages apps --include=*.ts --include=*.tsx` (outside `packages/host/src/speech/`) names only `packages/host/src/methods/Speech.ts` and `packages/host/src/index.ts`.
- `grep -n "SpeechDeps" -r packages tests` returns nothing; `grep -n "SpeechPort" packages/host/src/methods/Speech.ts` returns the type and its use.
- `git diff --stat` lists only the five files above, and no file under `packages/host/src/speech/`.
- `tests/guards/ratchet-exceptions.json` is unchanged.
- `docs/DICTATION.md` has the new paragraph; `bun run docs:check` is the owner's check.

### Deferred, and why

| Step | Why it waits |
|---|---|
| d1 plugin method and stream seam | In no plan. Needs its own spec first, and a small plugin as first user. |
| d2 models and consent into a plugin | Needs d1. Needs a consent migration test. |
| d3 session service into a plugin | Needs d1 with a stream, and d2. The hot path (`speech.audio`) adds hops. |
| d4 native capture through the bridge | Needs w8 (spec only) with a stream and an audio row. |
| d5 Settings > Voice and composer on plugin methods | Needs d2, d3 and a plugin settings seam that no plan has. |
| d6 worker-isolated third-party plugin | Needs w9 (spec only). No third-party need exists. |
| d7 delete the moved core code | Needs d3 and d4. |

Revisit only when the three conditions under "Recommendation" are true.
