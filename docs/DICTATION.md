# Dictation: the speech engine and model on the host

Dictation into the composer runs on the device: no cloud speech. The host half, the composer and Settings > Voice are built; the real-device checks are pending (last section). The host owns the engine, the model download and the one dictation session; the
`speech.*` methods are its wire (`docs/PROTOCOL.md`, domain `speech`). The plan is `docs/specs/2026-12-16-composer-dictation-plan.md`, the engine
choice is `docs/specs/research/2026-12-16-dictation-engine-spike.md`. The code is `packages/host/src/speech/` and `packages/host/src/methods/Speech.ts`.

## Parts

| File | What it is |
|---|---|
| `Engine.ts` | The seam: `SpeechEngine` (`load`, `transcribe`, `unload`, `onExit`), `SpeechEngineDriver` (name, `availability()`, `create()`), `SpeechError` (carries an `AiErrorCode`). |
| `ChildEngine.ts`, `EngineWorker.ts`, `EngineProtocol.ts` | The real engine: transcribe-cpp (koffi FFI) in a supervised Bun child, one JSON line per request and reply over stdio. CPU backend forced first. A request past its timeout kills the child, a crash fails the pending request and the next one restarts the child and loads the model again (limit of crashes in a row), an engine that does not load is `speech_engine_failed`. |
| `FakeEngine.ts` | The scripted engine of the tests: text per call, empty, crash, hang, load failure. |
| `Vad.ts` | Phrase cutting. `Vad` says whether a frame is speech; `VadCutter` is the pure cutter (a phrase closes after 0.6 s of silence, a click is dropped, a phrase is cut at 30 s, the open one is flushed at stop). Built: `EnergyVad` (RMS). Silero is a later swap-in behind `Vad`. |
| `Catalogue.ts` | The pinned model and the engine target per OS and architecture. |
| `ModelDownloadState.ts`, `ModelManager.ts` | The download machine and the manager (below). |
| `SessionState.ts`, `SpeechService.ts` | The session machine and the service (below). |

## The model and its data folder

The default model is Whisper tiny Q8_0 (multilingual GGUF, 45,981,088 bytes) from `handy-computer/whisper-tiny-gguf` at revision
`6687f30c99641ee265df421e582354adbc8848fc`, checked against its pinned sha256. Licence: Apache-2.0 per the model card of the GGUF conversion (the Whisper
weights are MIT from OpenAI); `speech.status` returns the licence and the source URL, and the settings page shows them before the download button.
The model is never bundled in the repository.

Nothing is downloaded, and nothing is recorded, before the person agrees: `speech.download` needs `consent: true` (else `speech_consent_required`). The
download streams to `<data dir>/speech/<revision>/<file>.part<attempt>`, is checked for size (more bytes than pinned stops it) and sha256, then renamed
into `<data dir>/speech/<revision>/<file>` (atomic). A cancel or a failure removes the partial file. At start a file of the right size already there is `ready`.
The data folder is the host option `speech.dataDir` (the API wires `--data`); the engine unpacked from the catalogue lives in
`<data dir>/speech/engine/<platform>-<arch>/`.

Download machine (`ModelDownloadState.ts`, the same phases, failures and events as the app's `ModelDownloadState.ts`, plus `Found`):

| state \ event | Download | Retry | Cancel | Remove | Found | Progress | Completed | Failed |
|---|---|---|---|---|---|---|---|---|
| not_downloaded | downloading | . | . | . | ready | . | . | . |
| downloading | . | . | not_downloaded | . | . | raise percent | ready | failed |
| ready | . | . | . | not_downloaded | . | . | . | . |
| failed | . | downloading | . | not_downloaded | . | . | . | . |

Progress, Completed and Failed of an older attempt change nothing. A failed download reports `speech_download_failed`.

## The session

One dictation session at a time. Phases and transitions are in the table of `SessionState.ts` (idle, listening, stopping, error). `speech.start` is refused with
`speech_not_available` (no engine here), `speech_model_missing` (model not ready), `speech_session_busy` (one is open) or `speech_engine_failed` (the engine did not load).
Audio frames (100 ms, 16 kHz mono Float32, base64) must arrive in `seq` order; at most `SPEECH_MAX_FRAMES_IN_FLIGHT` are unprocessed (the host chains
frame, VAD and transcription, so a slow engine pushes back). A frame or stop with another `run` than the session's is refused (`speech_session_not_found`). Events
(`phrase`, `final`, `empty`, `error`, `ended`) carry the client's `run`; `stop` flushes the open phrase and sends `final` (or `empty`); `stop` with `cancel`
discards. An engine failure ends the session with `error` then `ended` and never stops the host. The engine child is stopped after `SPEECH_IDLE_UNLOAD_MS`
without a session and when the host stops.

## Host methods

`speechStatus`, `speechDownload`, `speechDownloadCancel`, `speechStart`, `speechAudio`, `speechStop` and `speechFollow` of `IHost` (`Host.ts`), with the
option `speech?: { dataDir?, engine?, fetch?, service?, platform?, arch? }`. A test passes `FakeEngineDriver` and a fake `fetch`. `speechStatus` always
works, with no engine too: it says why.

## Platforms

| Platform | Engine package | Status |
|---|---|---|
| Windows x64 | `@transcribe-cpp/win32-x64-cpu-vulkan` | measured in the spike (needs the Visual C++ Redistributable 14.40 or newer) |
| macOS arm64 | `@transcribe-cpp/darwin-arm64-metal` | inferred from the published package |
| macOS x64 | `@transcribe-cpp/darwin-x64-cpu` | inferred |
| Linux x64 | `@transcribe-cpp/linux-x64-cpu-vulkan` | inferred (the CPU backend is forced, so a machine with no Vulkan loader still loads) |
| Linux arm64 | `@transcribe-cpp/linux-arm64-cpu-vulkan` | inferred |
| Windows arm64 | none published | `speech.status` says `available: false` with the reason |

The engine is found unpacked in the data folder, else as an installed `@transcribe-cpp/<target>` package (development). The catalogue has no pinned engine
archive (URL, size, sha256) yet: `engineArchive` is null for every target, so there is no download of the engine, and a device with no installed engine is
`available: false` ("not installed"). TODO(dictation): measure and pin one archive per target.

## Composer

The microphone button sits in the composer footer before Send (`features/dictation/DictationButton.tsx`, `useDictation.ts`, the words in `Messages.ts`). One `DictationController` is made per composer once `speech.status` (query key `keys.speech.status`, one raw shape) has answered. Nothing is recorded or downloaded before the person presses record, and the composer never downloads the model.

**States.** The session machine (`DictationState.ts`) owns them; the button only derives from `DictationView`:

| Phase | Button | Aria label |
|---|---|---|
| idle, error | microphone | Start dictation |
| preparing | spinner (a click stops) | Preparing the microphone |
| listening | three level bars (only here; no animation under prefers-reduced-motion) and a Cancel button | Stop dictation |
| stopping | spinner, a click is refused | Transcribing |

Sizes come from `--chrome-control-height`. A read-only pane (another pane has the session) disables the button and the chord, and cancels a recording.

**Shortcut.** `Ctrl+Alt+V` (`DICTATION_CHORD` in `features/layout/Keymap.ts`, reserved so no dock command takes it) on the composer. `Shortcut.ts` decides the mode on one key: a tap shorter than 300 ms toggles (the next press stops), a hold of 300 ms or more is push to talk (release stops). Escape cancels. The chord while the button opened the recording stops it.

**Insertion.** The caret is read when recording starts, every edit to the draft is logged, and the final text goes in at the mapped caret (`CommitTarget.ts`, `Commit.ts`). When the person moved to another session meanwhile, or cleared the box, the text goes to the clipboard and a toast says so (a failed copy says that instead).

**Failures** are toasts (`lib/Toast.ts` `notifyProblem`), one per failed run: microphone denied (the guidance of the OS: Windows privacy settings, macOS privacy settings, the sound server on Linux), model missing (with an Open settings action: the composer has no download; the model is downloaded in [Settings > Voice](#settings--voice)), engine failed, interrupted (device lost, session ended; nothing inserted), no speech (clears by itself after 2.5 s), transcription failed (with Retry).

**Capability.** `resolveDictation` (`CaptureFacts.ts`) chooses web capture, native capture or neither. When neither, or when the host has no engine (`speech.status` `availability.available` false, or the call failed), the button is not drawn. `unavailableReasonText(t, reason)` in `Messages.ts` is the text per `UnavailableReason`, shown by [Settings > Voice](#settings--voice).

**Native capture contract** (the Tauri shell, `src-tauri`; the Rust side is unverified: no Rust toolchain was available to build it). Commands: `dictation_native_available` (returns a bool), `dictation_capture_start` (`{ deviceId, onFrame: Channel }`) and `dictation_capture_stop`. The channel carries snake_case messages: `{ kind: "frame", pcm_b64 }` (1600 samples, 16 kHz mono PCM16 little endian), `{ kind: "level", level }` and `{ kind: "error", error_kind, message }`. `NativeAudioSource.ts` is the page side; `useDictation` loads the Tauri bridge only when `__TAURI_INTERNALS__` exists.

Tests: `tests/app/DictationButton.test.tsx` (the demo backend's scripted engine and a fake audio source).

## Settings > Voice

Tab `voice` of Settings, group This app (`features/settings/VoiceTab.tsx`, listed in `SETTINGS_TABS`). It is where the model is downloaded, the only place that does it. Preferences are app-only and live in `window.localStorage` through `features/dictation/VoicePrefs.ts` (guarded by try/catch, read with `useSyncExternalStore`); a change applies to the next dictation, not to one running. The page and the composer button share one query key, `keys.speech.status` (one raw shape; views are made with `select`).

| Section | What it shows |
|---|---|
| Availability | Why dictation can or cannot run: the capability reason (`unavailableReasonText(t, reason)` of `Messages.ts`), the host's own reason from `speech.status` (`availability.reason`, platform and arch), and the guidance of the OS when the microphone is denied (`permissionGuidanceFor`) |
| Consent | The text before any download: speech runs on this device, no audio leaves it, the only network call is the model download after the person presses Download, nothing is recorded before they press record. The model's name, size, licence and source (`speech.status` `model`) are shown |
| Model | Download (sends `speech.download` with `consent: true`, only on that click), the percent while downloading, Cancel (`speech.download_cancel`) and Retry after a failure |
| Language | The dictation language; Auto is the default (`language` of `speech.start`) |
| Microphone | The system default or one device; the id is passed to the web and native sources as `deviceId` |
| Shortcut mode | Auto (a tap toggles, a hold of 300 ms or more is push to talk), Toggle or Push to talk; the chord is `Ctrl+Alt+V` |

**Download machine.** `ModelDownloadState.ts` (`reduceModelDownload`): phases NotDownloaded, Downloading, Ready, Failed, the same states as the host's `SpeechModelState` (`speech.status` `model_state.state`). Events: download, progress, completed, failed, cancel, retry and remove; a stale event (an old attempt) changes nothing. Failures are network, checksum, disk full and unknown, each with its own text. The page derives its buttons from the phase.

**Consent rules.** The composer never downloads. The Voice page sends `consent: true` only from a click on Download, and Retry is a new click. Nothing is fetched on opening the page or on a reload, and the model is the only network call dictation makes.

**Availability per platform.** The button is hidden (and the page says why) when:

| Case | Reason shown |
|---|---|
| Windows arm64 | no speech engine is published for this processor |
| Linux (WebKitGTK) without media streams and without native capture | the web view cannot open a microphone |
| Insecure context (not https, localhost or the app origin) | the browser refuses microphone access |
| The host has no engine, or `speech.status` failed | the host's `availability.reason` (for example "not installed") |

On Windows x64, macOS and Linux with a working capture path, the button shows once the engine is available and the model is ready.

Tests: `tests/app/VoicePrefs.test.ts` (the preferences and their storage), `tests/app/VoiceTab.test.tsx` (the page on the demo backend's scripted download).

## Pending real-device gates

These cannot be proven without hardware and are not claimed:

- `EngineWorker.ts` and `ChildEngine` against the real transcribe-cpp: written from its documented API (`initialize`, `TranscribeModel.load`, `createSession`, `session.run`); only the line protocol is tested (with a stub worker) and the service with `FakeEngine`.
- The `backend: "cpu"` option name of the load, and the load of the engine from the compiled sidecar (`Sidecar.ts`, re-entered through `process.execPath`): unproven.
- Windows x64 end to end with a microphone; Windows arm64 shows the not-available message.
- macOS arm64 and x64: the engine libraries load under the hardened runtime; the microphone prompt.
- Linux x64 and arm64 (PipeWire, PulseAudio, Flatpak, Snap): the engine loads without a Vulkan driver.
- The Silero VAD (only the energy VAD is built).
- The microphone prompt on first use, per OS, with the real device (the composer shows its denied toast only on a real denial).
- Windows: the WebView2 microphone permission is granted for the app origin only, never for others.
- macOS: the WKWebView needs the microphone usage description in the plist and the audio-input entitlement; the native path needs the same for the app itself.
- Linux: WebKitGTK media streams (`enable-media-stream`) for the web path; the cpal native path on PipeWire, PulseAudio, Flatpak and Snap (portal access).
- Voice page, per OS (Windows x64, macOS arm64 and x64, Linux x64 and arm64): the device labels listed before the microphone permission is given (they may be empty until then), and the first-run consent flow (open Settings > Voice, Download, progress, Ready, then record in the composer) on Windows, macOS and Linux.
- Voice page, native path: the device list of the cpal capture (Linux PipeWire, PulseAudio, Flatpak, Snap) and the chosen `deviceId` reaching the stream.
- Voice page: the language list against the model's real languages (not checked on a device).
- The native Rust commands (`dictation_native_available`, `dictation_capture_start`, `dictation_capture_stop`) are unverified (not compiled here).
