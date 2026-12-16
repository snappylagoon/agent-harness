# Dictation

Dictation puts speech into the message box of the app as text. It is a caller of the one transcription client of the AI API (`AiClient.transcribe`, kind `transcription`, [AI_API.md](AI_API.md)). It is local by default: the audio stays on the device unless the person picks another address and agrees. The plan and its decisions: [specs/2026-12-16-dictation-transcription-client-plan.md](specs/2026-12-16-dictation-transcription-client-plan.md) (the composer, the shortcut and the capture: [specs/2026-12-16-composer-dictation-plan.md](specs/2026-12-16-composer-dictation-plan.md)).

## Architecture

```
mic - AudioSource (web or cpal) - 100 ms PCM16 frames - ws speech.audio -> host SpeechService
                                                                           | session reducer + VAD cut a phrase
                                                                           v
                                                         AiClient.transcribe("<address>", WAV)
                                                  +----------------+------------------+
                                        local:whisper-tiny   openai:whisper-1   <harness>:<model>
                                        transcribe_cpp        openai binding     openai binding, base_url = other host
                                        binding + port
                                               |
                                       LocalTranscriber port (core)
                                               |  implemented in the host by
                                       ChildEngineDriver: supervised Bun child, transcribe-cpp over koffi
```

- **App** (`apps/agent-harness-app/src/features/dictation/`): the `AudioSource` is the web one (`WebAudioSource`, an audio worklet) or the native one (`NativeAudioSource`, see [APP.md](APP.md), "Native microphone capture"). The controller (`DictationController`, with the state in `DictationState`) sends 100 ms frames of 16 kHz mono PCM16 (3200 bytes, base64 in `pcm_b64`). Every event carries the client's `run`; an event with an old `run` is dropped.
- **Host** (`packages/host/src/speech/`): `SpeechService` keeps the session (`SessionState`, a reducer) and the voice activity detector (`Vad`). The VAD hears every frame, so the live session stays on the host. For each phrase it builds a PCM16 mono 16 kHz WAV and calls `AiClient.transcribe` with the address of the session. The network cost with a remote address is the voiced phrases only.
- **Constants** are in `packages/core/src/Speech.ts` (`SPEECH_FRAME_BYTES`, `SpeechEventKind`, `SpeechDestination`, `DEFAULT_DICTATION_MODEL`).

## The local binding and the port

The binding `TranscribeCppBinding` (protocol `transcribe_cpp`, `packages/core/src/bindings/transcribe-cpp/`) lives in `core` and depends only on the `LocalTranscriber` port (`packages/core/src/LocalTranscriber.ts`: availability, and transcribe of PCM16 16 kHz with a language and an abort signal). So core stays browser-safe: nothing the app imports reaches `node:` or `bun:`. The provider `local` and the model `whisper-tiny` (`local:whisper-tiny`, cost 0) are in `config/model_providers.yaml` and `config/model_labs.yaml`. The binding reads PCM16 mono 16 kHz WAV only (the codec is `core/Wav`); any other audio is `unsupported_audio_format`. With no engine, the call is `speech_not_available`.

The host implements the port with `ChildEngineDriver` (`ChildEngine.ts`, `DriverTranscriber.ts`): a supervised Bun child (`EngineWorker.ts`, the messages in `EngineProtocol.ts`) that loads `transcribe-cpp` through koffi on the CPU backend. The child exits when idle (`SPEECH_IDLE_UNLOAD_MS`) and when the host stops. `createLocalSpeech({ dataDir, engineDir? })` builds the driver and the model manager; the API server gives them to the host (`localTranscriber`, `speech: { models, dataDir }`, [HOST.md](HOST.md)). Tests use a fake engine (`FakeEngine.ts`) and no network.

## The bundled engine

The engine is bundled, not downloaded. `transcribe-cpp` 0.6.0 and `koffi` are pinned in `packages/host/package.json`; the platform packages `@transcribe-cpp/<target>` are optional dependencies, so a build installs the one for its platform. A compiled program embeds JavaScript only, so the engine ships as plain files in a resource folder, `<resources>/speech-engine/<platform>-<arch>/`, written by `scripts/PackageEngine.ts` (a `node_modules` tree plus `worker.js`). The same step is the build check: it fails and names the package or native file when one is missing. The driver finds the folder from the `engineDir` option, then `AGENT_HARNESS_ENGINE_DIR`, then the managed runtime layout, then `node_modules` in development. In a compiled sidecar the child is the sidecar itself started with `BUN_BE_BUN=1`. The packaging step, the layout and the Windows notes: [COMPILED_BUILD.md](COMPILED_BUILD.md), "The bundled speech engine". Nothing downloads the engine at run time.

## The model

Only the model is downloaded, and only after the person agrees. The pinned model is Whisper tiny, Q8_0, multilingual (`WHISPER_TINY` in `Catalogue.ts`: URL on Hugging Face at a fixed revision, about 46 MB, SHA-256 checked). `ModelManager` downloads to the data dir (`speech/`), verifies the hash, and keeps one download at a time (`ModelDownloadState`: the states are in `SpeechModelState`). `speech.download` needs `consent: true`; `speech.download_cancel` removes the partial file. With no model, `speech.start` for a local address is `speech_model_missing`.

## Destination and consent

The setting `dictation.model` holds the address (`<provider>:<model>`); the default is `local:whisper-tiny`. The destination is derived from the address and the stored consent (`Destination.ts`, `Consent.ts`):

| State \ event | Select local | Select remote | Consent | Revoke | Provider removed |
|---|---|---|---|---|---|
| `local` | `local` | `remote_needs_consent` (no stored consent) or `remote` | ignored | ignored | `local` |
| `remote_needs_consent` | `local` | `remote_needs_consent` (new address) | `remote` | ignored | `local` |
| `remote` | `local` | `remote_needs_consent` or `remote` (new address) | ignored | `remote_needs_consent` | `local` |

`speech.start` is refused with `speech_consent_required` in `remote_needs_consent`. The consent is per address (`speech.consent`: `model`, `granted`); a local address always answers granted.

## Remote addresses

A remote address is one provider entry; there is no code per remote.

- **OpenAI and OpenRouter:** the `openai` binding posts the WAV to `{base_url}/audio/transcriptions`.
- **Another agent-harness host:** a provider of protocol `openai` whose `base_url` is the other host's `/api/v1/ai` reaches its `audio/transcriptions` route, for example `hostb:local:whisper-tiny`. The token needs `ai:perception` there. Proof without a network: `tests/api/SpeechRemote.test.ts` (two hosts in one process).
- **A remote host:** if the whole host is remote, the app talks to it over the socket as for everything else, and the engine runs there.
- **An external engine server** (an OpenAI-compatible whisper server) is one more provider with a local `base_url`.

## Methods, CLI and errors

The `speech.*` methods (`status`, `consent`, `download`, `download_cancel`, `start`, `audio`, `follow`, `stop`) are in [PROTOCOL.md](PROTOCOL.md), "Speech"; the REST routes in [API_SERVER.md](API_SERVER.md), "Speech"; the client in [CLIENT_SDK.md](CLIENT_SDK.md). `speech.audio` is a WebSocket request only. CLI: `agha speech status [--model]`, `speech download --consent`, `speech download-cancel`, `speech consent <address> [--revoke]` ([CLI.md](CLI.md)).

| Code | Meaning |
|---|---|
| `speech_not_available` | No engine for this platform, or it did not load; `speech.status` gives the reason |
| `speech_consent_required` | A remote address without consent, or a download without `consent: true` |
| `speech_model_missing` | The local model is not downloaded or not verified |
| `speech_engine_failed` | The engine failed on a phrase |
| `speech_session_busy`, `speech_session_not_found` | One session at a time; an unknown session |
| `speech_download_failed` | The model download failed |
| `unsupported_audio_format` | The local binding got audio that is not PCM16 mono 16 kHz WAV |

## Platforms

| Platform | Local engine | Remote address |
|---|---|---|
| Windows x64 | yes (CPU and Vulkan package) | yes |
| macOS arm64 | yes (Metal) | yes |
| macOS x64 | yes (CPU) | yes |
| Linux x64 | yes (CPU and Vulkan) | yes |
| Linux arm64 | yes (CPU and Vulkan) | yes |
| Windows arm64 | no: no engine is published; `local` reports unavailable with the reason | yes |

A Linux build needs the ALSA development libraries for native capture; Windows needs the Visual C++ 2015-2022 x64 runtime 14.40 or newer.

## App

Settings > Voice shows whether the local engine can run, the Transcription model picker (fed by `ai.transcriptions.models`), the line that says where the audio goes, the consent button for a remote address, the model download, the language, the microphone and the shortcut. The composer the button is one named state (`features/dictation/ButtonState.ts`, a pure decision with a table). Hidden: the host has not answered yet, the capability is not resolved or is unavailable for a microphone reason, or this OS and architecture have no engine build. Ready: the local engine and model are ready, or the address is remote and the person consented; the button records. Setup: the engine is missing from this install, the local model is not downloaded, is downloading or failed, or a remote address needs consent; the button is drawn quiet (a muted microphone with a tooltip that says what is missing, with the progress while downloading) and a click opens Settings > Voice and records nothing. The chord is Ctrl+Alt+V (a tap toggles, a hold is push to talk). See [APP.md](APP.md).

## Not yet proven (device gates)

Automated tests use fakes. A person must still run these:

- Each platform (Windows x64, macOS arm64 and x64, Linux x64 and arm64) loads the bundled engine and transcribes a spoken sentence.
- macOS: the unsigned `.dylib` question (library validation) in a signed build.
- Windows: an update replaces the engine files after the app quit.
- One real remote run (host A to a real server B).
- The compiled sidecar: the spike measured on Windows x64 that a child of the compiled program loads the engine from the resource folder; macOS and Linux are inferred. The sidecar entry still needs the plugin modules passed in (the gap in [APP.md](APP.md), "Building the sidecar").

## Live proof

The opt-in test `tests/api/SpeechLive.test.ts` runs the real engine and the pinned model on a sample file. It is skipped unless the env var `AGENT_HARNESS_LIVE_SPEECH_SAMPLE` names a PCM16 mono 16 kHz WAV. It uses a temporary data dir. It is outside the golden tiers. The result of the run: [specs/reports/2026-12-16-dictation-live-proof.md](specs/reports/2026-12-16-dictation-live-proof.md).
