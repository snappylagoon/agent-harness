# Dictation through the transcription client (local first, remote when you choose)

Status: Built on the integration branch, 2026-12-16 (written against `dev` at `f5f89ea1`, which is `dev` **without** the first dictation merge `5d9175ab`; its branch `feature/composer-dictation` was the source to re-land from). Steps tr1 to tr7 are done: contracts and the local binding, the bundled engine and child driver, the session service and the speech methods, the SDK multipart upload and the two-host remote proof, the app slice, native capture, and the docs ([../DICTATION.md](../DICTATION.md)) with an opt-in live proof. Tested with fakes; the device gates are pending (each platform transcribes a spoken sentence, macOS library validation of the unsigned dylib, Windows update after quit, one real remote run, the compiled sidecar beyond the Windows x64 spike). This plan replaces the host and engine parts of [2026-12-16-composer-dictation-plan.md](2026-12-16-composer-dictation-plan.md); that plan still holds for the composer, the shortcut and the capture on each platform.

## Why a new shape

The first merge built dictation as a separate stack: `speech.*` methods, a host service that called an engine seam directly, and its own model manager. It skipped the transcription client that already exists. Two things followed:

1. The button never showed in a real build: nothing put the engine on the device (the package was not a dependency and the catalogue had no archive).
2. Dictation could not use any other transcription model, local or remote, because it bypassed the address resolver, provider routing and scopes.

What already exists on `dev` (read, not changed by the revert):

| Piece | Where | State |
|---|---|---|
| `transcription` kind | `packages/core/src/ai/Kinds.ts:111` | path `audio/transcriptions`, scope `ai:perception`, backends `openrouter` and `openai` |
| `AiClient` transcribe over offerings | `Client.ts`, `MediaCall.ts` (`transcribeOver`), `MediaKinds.ts` (`TranscribeRequest`, multipart upload) | resolves `<provider>:<model>`, falls back across offerings |
| `openai` binding | `bindings/openai/Binding.ts` | `POST {base_url}/audio/transcriptions`, multipart; "a local server needs no key" |
| REST route | `apps/agent-harness-api/src/v1/Router.ts` (`transcriptions`) | JSON or multipart, calls `host.modelApi.transcribe` |
| SDK | `apps/agent-harness-client-sdk/src/Ai.ts` (`ai.transcriptions.create`, `.models`) | JSON body only: no multipart file upload |
| Operations | `core/src/operations/Names.ts` | endpoint kinds are chat, decision, extraction, embedding, rerank. Not prepared for transcription, and they should not be: an operation is a side call with a prompt; dictation is person-started and has no prompt. A later voice operation would add a `Transcription` endpoint kind. |

## Goal and principles

- One way to transcribe: the `transcription` kind of `AiClient`. Dictation is a caller of it, like any other.
- **Local by default.** The default address is a local model on the host. Nothing leaves the device unless the person picks another address and agrees.
- **Remote when chosen.** A remote address is a provider entry (OpenAI, OpenRouter, or another agent-harness server through its own `/api/v1/ai/audio/transcriptions`). No new code per remote.
- **Remote host works.** If the whole host is remote, the app talks to it over the socket as it does for everything else; the engine runs there.
- The engine is **bundled with the app** (as Orca does), not downloaded. Only the model is downloaded, after consent.

## Architecture

```
mic ─ AudioSource (web or cpal) ─ 100 ms PCM16 frames ─ ws speech.audio ─▶ host SpeechService
                                                                            │ session reducer + VAD cut a phrase
                                                                            ▼
                                                          AiClient.transcribe("<address>", WAV)
                                                   ┌────────────────┼──────────────────┐
                                         local:whisper-tiny   openai:whisper-1   <harness>:<model>
                                         transcribe_cpp        openai binding     openai binding, base_url = remote server
                                         binding + port        (existing)         (existing)
                                                │
                                        LocalTranscriber port (core)
                                                │  implemented in host by
                                        ChildEngineDriver: supervised Bun child, transcribe-cpp over koffi, CPU backend
```

Decisions:

1. **Core stays browser-safe.** The `transcribe_cpp` binding lives in `packages/core/src/bindings/` and depends only on a `LocalTranscriber` port (`availability()`, `transcribe(pcm16k, language, signal)`). The child-process driver lives in `packages/host/src/speech/` and is injected where the host builds its bindings (as `Deps.ts` injects fetch for the http bindings). A guard already forbids `node:` and `bun:` imports in what the app reaches.
2. **The live session stays on the host.** `SpeechService` keeps the session reducer and the VAD and cuts phrases; per phrase it calls `AiClient.transcribe` instead of an engine. Reason: the VAD must hear every frame, and the network cost is only the voiced phrases when the address is remote (PCM16 mono 16 kHz is 32 KB/s of speech). Moving the VAD to the client and sending only batch calls is possible, but it would put the VAD in the browser and lose the engine's Silero VAD role; not chosen.
3. **Wire audio is PCM16, not Float32.** The first build sent Float32 base64 (about 85 KB/s while listening, computed from the wire comment); PCM16 base64 is about 43 KB/s. It matters most when the host is remote.
4. **Provider and model.** A provider row `local` with protocol `transcribe_cpp` in `config/model_providers.yaml` and one model card (`whisper-tiny`, the pinned Q8_0 model) with the audio/transcription capability. The `transcription` kind row lists the new backend. The settings key `dictation.model` holds the address; the default is `local:whisper-tiny`.
5. **Local audio format.** The local binding accepts PCM16 mono 16 kHz WAV only (no ffmpeg). Any other format: `unsupported_audio_format` (a new `AiErrorCode`). `SpeechService` builds that WAV itself.
6. **Engine delivery: bundled.** `transcribe-cpp` 0.6.0, `koffi`, and the five `@transcribe-cpp/<target>` packages are pinned in the sidecar's package set (the platform ones as optional dependencies so each build installs one). The Tauri build ships the unpacked packages as a resource folder; the driver finds them there (development: `node_modules`). Orca does the same (pinned dependencies plus a packaging step with a check that fails the build when a package is missing). No runtime engine download, no unpacker.
7. **External engine servers** (a whisper.cpp or other OpenAI-compatible server) need no code: they are one more provider with a local `base_url`. A supervisor that spawns one is out of scope. I could not confirm that an "audio-cpp" server exists; `transcribe.cpp` ships bindings only.
8. **Consent for audio leaving the device.** Choosing an address whose provider is not local shows where the audio goes and needs a stored consent for that address (T3 Code asks first for a destination: device, environment or cloud). The model download needs consent as before.
9. **Windows arm64:** no engine is published, so `local` reports unavailable with the reason; a remote address still works there.

## States and events

Kept from the first build (reducers and tables carry over with their tests): the dictation session reducer in the app (idle, preparing, listening, stopping, error, with a `run` counter for stale events), the host session reducer, and the model download machine.

New, small: the **destination** of dictation, derived from `dictation.model` and the consent store.

| state \ event | SelectAddress(local) | SelectAddress(remote) | Consent(address) | Revoke(address) | ProviderRemoved |
|---|---|---|---|---|---|
| Local | Local | RemoteNeedsConsent (if no stored consent for it) or Remote | ignored | ignored | Local |
| RemoteNeedsConsent | Local | RemoteNeedsConsent (new address) | Remote | ignored | Local |
| Remote | Local | RemoteNeedsConsent or Remote (new address) | ignored | RemoteNeedsConsent | Local |

`speech.start` is refused (`speech_consent_required`) in `RemoteNeedsConsent`. Every state change drops events carrying an old `run`.

## Steps (one vertical slice each, unique step ids)

- **t0 Baseline (done in this change):** the first merge is reverted on `dev`; the spike report is restored; the branch `feature/composer-dictation` stays. Re-landing means `git checkout feature/composer-dictation -- <paths>` and adapting, not cherry-picking the merges. Also fixed here: two stale catalogue and method-list gaps from the task-folder merge, and the Dispatcher method count.
- **t1 Contracts and the local binding (core):** `core/src/Speech.ts` constants and the speech error codes from the branch, plus `unsupported_audio_format`; the `LocalTranscriber` port, the `transcribe_cpp` binding, the PCM16 WAV codec (pure), the kinds-table backend, the provider row and model card. Tests with a fake port: `AiClient.transcribe("local:whisper-tiny", wav)` returns text, a wrong format is refused, an unavailable engine is `speech_not_available`. Gate: the REST route `/ai/audio/transcriptions` answers the same call.
- **t2 Engine bundling and child driver (host):** re-land `ChildEngine`, `EngineWorker`, `EngineProtocol`, `Engine`, `FakeEngine` and the model-only `Catalogue`, `ModelManager`, `ModelDownloadState` (drop `ENGINE_TARGETS.engineArchive`). Pin the engine packages, add the packaging step and the build check, locate the engine in the resource folder. **First, a short spike:** can the compiled sidecar load the native files from that folder (the compiled build embeds JS, not `.node` files)? Windows note: a loaded library locks its files; the child exits on idle unload and on quit so an update can replace them (Orca skips on-device dictation in its Windows server for this reason). The driver and the binding are connected where the host builds its bindings.
- **t3 Session service and the speech methods:** re-land `SessionState`, `Vad`, `SpeechService`, the 7 `speech.*` protocol methods (plus scopes and wire types), the host methods, API bindings, CLI commands, demo backend; reshape `SpeechService` to call `AiClient.transcribe`, and `speech.audio` to carry PCM16. `speech.start` takes an optional `model` address. `speech.status` reports the destination state, the engine availability and the model state. Tests: the existing session tables, plus a phrase through a fake provider and the consent refusal.
- **t4 Client SDK and the remote proof:** multipart upload in `ai.transcriptions.create` (file bytes plus form fields); the speech methods on the SDK surface (check how `Socket.ts` exposes methods first). A test with two hosts in one process: host A has a provider `openai` with `base_url` set to host B's `/api/v1/ai`; host B serves the route with a fake local engine; a phrase on A comes back as B's text. No real network.
- **t5 App slice:** re-land the dictation folder as it is (`Audio`, `AudioSource`, `AudioWorklet`, `Capability`, `CaptureFacts`, `Commit`, `CommitTarget`, `DictationButton`, `DictationController`, `DictationState`, `FakeAudioSource`, `Messages`, `NativeAudioSource`, `Shortcut`, `SourceFailure`, `VoicePrefs`, `WebAudioSource`, `useDictation`), the Composer and Keymap wiring and the locale files. Adapt: the controller sends PCM16; `VoiceTab` gets a **Transcription model** picker fed by `ai.transcriptions.models`, the where-the-audio-goes line and the consent button, and the local model download. The button shows when the destination is usable (local engine and model ready, or a consented remote address).
- **t6 Native capture and docs:** re-land `audio_capture.rs` (cpal), `Cargo.toml`/`Cargo.lock`, the plist and entitlements, `tauri.conf.json`, `lib.rs`. Write `docs/DICTATION.md` for the new shape and update `docs/APP.md`, `docs/PROTOCOL.md`, `docs/API_SERVER.md`, `docs/CLI.md`, the indexes and `CHANGELOG.md`. Linux builds need the ALSA development libraries.
- **Order:** t1; then t2 and t3 in parallel (t3 uses the fake engine until t2 lands); then t4 and t5; t6 can start after t1. Each step merges into `dev` after its scoped tests, `bun run test:guards` and `bun run docs:check` pass. For a swarm: step ids `tr1` to `tr6` (the first swarm collided with old `step/s1` branches), and check every merge's file list for unrelated files.

## Verification

- Automated: the tests named in each step, `test:guards`, `docs:check`, both typechecks. Run the golden tests only (`bun run golden --tier=app` at the end), as `AGENTS.md` says.
- **Device gates (a person runs them):** each platform (Windows x64, macOS arm64 and x64, Linux x64 and arm64) loads the bundled engine and transcribes a spoken sentence; macOS: the unsigned `.dylib` question (library validation) in a signed build; Windows: an update replaces the engine files after the app quit; one real remote run (A to a real server B).
- The evidence gate does not apply: no system prompt, tool description or meter text changes. The spike's accuracy caveat stands: one clean clip, one synthetic voice.

## Risks and open questions

- **Compiled sidecar and native files** (t2 spike): the biggest unknown. Fallback: ship the engine as a separate resource run by the child with the system Bun, or keep the optional runtime download from the earlier draft.
- **Installer size:** +4 to +67 MB per platform (plus the 46 MB model downloaded later).
- **Usage ledger:** I did not check whether media calls are recorded. Check in t1; a local call should record zero cost.
- **Model card and provider shape:** `config/model_providers.yaml` and `model_labs.yaml` formats were not read in detail; t1 starts by reading them.
- **Remote latency:** one HTTP call per phrase; fine on a LAN, and the person sees the phrase after the pause that ended it.
- **Audio kept?** Nothing is stored. A retry after a remote failure would need the phrase kept in memory; not planned.

## Out of scope

Larger models (Parakeet, Whisper turbo), streaming transcription kinds, a supervisor for external engine servers, diarization, an operation that uses transcription, Windows arm64 local engine.

## Spike t2: bundled engine and the compiled sidecar

Status: measured on Windows x64 (Bun 1.4.5, `transcribe-cpp` 0.6.0, koffi 3.5.0, 16 Dec 2026). macOS and Linux are inferred (same Bun behaviour, not run).

Question: can a child process started by the compiled sidecar load the native engine files from a resource folder? Setup: `scripts/PackageEngine.ts` wrote a node_modules-shaped tree (`transcribe-cpp`, `koffi`, `@koromix/koffi-win32-x64`, `@transcribe-cpp/win32-x64-cpu-vulkan`); a probe script ran `initialize({ backend: "cpu" })`.

| Launch | Result |
|---|---|
| (a) system Bun, cwd = engine folder | works |
| (b) Bun runtime copied into the folder (`runtime/bun.exe`, as the managed build ships), cwd = engine folder | works |
| (b2) same runtime, cwd = any other folder, script inside the folder | works |
| (c) a `bun build --compile` binary that spawns `[bun.exe, probe.mjs]` with `cwd` = engine folder | works |
| (c2) the compiled binary re-entering itself as Bun (`BUN_BE_BUN=1 <binary> probe.mjs`, cwd = engine folder) | works |
| worker file outside the folder, `[bun.exe, elsewhere.mjs]` with cwd = engine folder | works (Bun also resolves bare imports from the cwd) |
| (d) the compiled binary importing the engine in its own process from the external folder | works (not used: the child isolation measured in the d0 spike stays) |

Finding: the compiled sidecar embeds JavaScript only, so the engine stays OUTSIDE the binary as plain files, and the child is a separate Bun process. The prebuilt fallbacks of the Risks list (system Bun, runtime download) are not needed.

Final convention (B and C read this):

- **Folder:** `<resources>/speech-engine/<platform>-<arch>/`, written by `scripts/PackageEngine.ts`. It holds `node_modules/{transcribe-cpp,koffi,@koromix/koffi-<os>-<arch>,@transcribe-cpp/<target>}` and `worker.js` (the bundled `EngineWorker.ts`; `transcribe-cpp` and `koffi` stay external). `<resources>` is `src-tauri/resources` in a build, the Tauri resource directory (`.../resources`) when installed, and the managed version directory on Windows (`resources/managed/<digest>/speech-engine/win32-x64`). Windows arm64 has no folder: the driver reports unavailable.
- **Finding the folder (driver):** the `engineDir` driver option; else the env var `AGENT_HARNESS_ENGINE_DIR` (the shell or outer sets it to the folder); else, for the Windows managed runtime, `../speech-engine/<platform>-<arch>` relative to `runtime/bun.exe`; else (development) `node_modules` found from `process.cwd()` and the worker source file.
- **Launch:** command `[bun, <folder>/worker.js]`, cwd = the folder, env = a minimal one (PATH only; nothing secret). `bun` is `process.execPath` when it is a Bun runtime (the managed `runtime/bun.exe`, or Bun in development). In a compiled sidecar `process.execPath` is the sidecar itself: the command is then `[process.execPath, <folder>/worker.js]` with `BUN_BE_BUN=1` in the child's env, so no second runtime ships. Without `engineDir` in development the command stays `[process.execPath, EngineWorker.ts]`.
- **Open points, outside this step:** the Rust outer for the Windows managed build does not yet export `AGENT_HARNESS_ENGINE_DIR` or verify the engine files (the TypeScript preparation hashes them and folds them into the version digest, and the runtime-relative lookup above needs no env); the Visual C++ 2015-2022 runtime 14.40 or newer is a prerequisite on Windows (documented in `docs/COMPILED_BUILD.md`).
