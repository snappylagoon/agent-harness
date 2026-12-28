# Dictation

Dictation puts speech into the message box of the app as text. It is a caller of the one transcription client of the AI API (`AiClient.transcribe`, kind `transcription`, [AI_API.md](AI_API.md)). It is local by default: the audio stays on the device unless the person picks another address and agrees. The plan and its decisions: [specs/2026-12-16-dictation-transcription-client-plan.md](specs/2026-12-16-dictation-transcription-client-plan.md) (the composer, the shortcut and the capture: [specs/2026-12-16-composer-dictation-plan.md](specs/2026-12-16-composer-dictation-plan.md)).

## Architecture

The speech code in `packages/host/src/speech/` imports only core and itself. The host reaches it through `methods/Speech.ts` (type `SpeechPort`) and the package index. The guard `tests/guards/SpeechBoundary.test.ts` keeps both rules.

```
mic - AudioSource (web or cpal) - 100 ms PCM16 frames - ws speech.audio -> host SpeechService
                                                                           | session reducer + VAD cut a phrase
                                                                           v
                                                         AiClient.transcribe("<address>", WAV)
                                                  +----------------+------------------+
                                        local:<model id>     openai:whisper-1   <harness>:<model>
                                        transcribe_cpp        openai binding     openai binding, base_url = other host
                                        binding + port
                                               |
                                       LocalTranscriber port (core)
                                               |  implemented in the host by
                                       ChildEngineDriver: supervised Bun child, transcribe-cpp over koffi
```

- **App** (`apps/agent-harness-app/src/features/dictation/`): the `AudioSource` is the web one (`WebAudioSource`, an audio worklet) or the native one (`NativeAudioSource`, see [APP.md](APP.md), "Native microphone capture"). The controller (`DictationController`, with the state in `DictationState`) sends 100 ms frames of 16 kHz mono PCM16 (3200 bytes, base64 in `pcm_b64`). Every event carries the client's `run`; an event with an old `run` is dropped.
- **Host** (`packages/host/src/speech/`): `SpeechService` keeps the session (`SessionState`, a reducer) and the voice activity detector (`Vad`). The VAD hears every frame, so the live session stays on the host. For each phrase it builds a PCM16 mono 16 kHz WAV and calls `AiClient.transcribe` with the address of the session. The network cost with a remote address is the voiced phrases only.
- **Timing hook** (internal, not a wire change): `SpeechServiceOptions.onPhraseTiming` is called once per decoded phrase with a `PhraseTiming` (`phraseSeq`, `speechEndMs`, `closedMs`, `decodeStartMs`, `decodeEndMs`, `samples`, `flushed`), all from the injected clock. It is off by default and an error in it is ignored. The latency replay uses it.
- **Constants** are in `packages/core/src/Speech.ts` (`SPEECH_FRAME_BYTES`, `SpeechEventKind` (with `partial`), `SPEECH_PARTIAL_EVERY_MS`, `SPEECH_PARTIAL_MAX_PHRASE_MS`, `SpeechDestination`, `DEFAULT_DICTATION_MODEL`).

## Backpressure of `speech.audio`

One definition of "ack", one window. The ack of a frame (`{ accepted_seq }`) means the host holds the frame in its queue; it does not mean the frame was processed. The host queue is measured in audio time: at most `SPEECH_MAX_QUEUED_FRAMES` (300 frames, 30 s) accepted frames wait for the phrase cutter and the transcription. `speech.start` of a local model starts loading the engine in the background (see "The local binding and the port"), so the first phrase usually finds it ready. If the load is not done (about 4 s for Parakeet), the audio of the next seconds waits in the queue and the recording goes on.

| Host queue | `speech.audio` (the next `seq`) | Effect |
|---|---|---|
| below the cap | accepted, ack at once | the frame is queued; `expectedSeq` rises |
| at the cap | `speech_backpressure` (HTTP 429, retryable) | nothing is taken, `expectedSeq` is unchanged, the session goes on |
| any, a seq that is not the next | `invalid_input` | not taken |
| session failed or over | `speech_engine_failed` or `speech_session_not_found` | the session is over |

The client (`features/dictation/FrameSender.ts`) owns the frames the host did not accept yet. It keeps at most 2 `speech.audio` calls in flight (a window of calls only; it says nothing of how much audio the host holds). On `speech_backpressure` it stops sending, waits for the calls in flight to answer (frames behind a refused one are refused too, because the host takes only the next `seq`), puts the refused frames back in front of the queue in order, waits `SPEECH_BACKPRESSURE_RETRY_MS` (100 ms) and sends again from the lowest refused `seq`. A refusal is never a session failure; nothing is dropped, merged or reordered. The buffer of the client is bounded too: more than `SPEECH_MAX_CLIENT_BUFFERED_FRAMES` (300, 30 s) not yet accepted ends the recording with the backpressure error (the engine did not keep up for a minute). Stop sends every queued frame, then `speech.stop`; cancel drops the buffer and tells the host to discard its queue; a resend timer that fires after a cancel or a new session does nothing (the sender is closed with its session). The sender's own transitions are in the table at the head of `FrameSender.ts`.

## What the person sees when a session fails

`speech.follow` sends an `error` event with the wire `code`; the controller maps it to a closed reason (`HostFailure` in `DictationState.ts`) and the toast says it (`features/dictation/Messages.ts`):

| code or cause | reason | text |
|---|---|---|
| `speech_engine_failed`, `speech_not_available` (local address) | `engine_stopped` | The speech engine stopped (`<cause>`). Try again, or pick a smaller model in Settings > Voice. The log is speech/host.log in the app data folder. (with Open settings); with no cause the text is the plain "The speech engine stopped. Try again, or pick a smaller model in Settings > Voice." |
| `speech_engine_failed` (remote address) | `remote` | The remote speech service returned an error. Nothing was inserted. |
| `speech_model_missing` | `model_missing` | The speech model is not downloaded yet. |
| the frames outgrew the buffer | `backpressure` | The speech engine could not keep up with the recording. Try again, or pick a faster model in Settings > Voice. |
| the microphone disappeared | `device_lost` | The microphone was disconnected. Nothing was inserted. |
| the stream ended, any other code | `interrupted` (while stopping: `transcription`, with Retry) | Dictation was interrupted. Nothing was inserted. |

The `error` event also carries `detail`: the engine's own message, cut to 200 characters (the same text as the host log line, no audio and no transcript). The app shows it in the toast of an engine failure only (`DictationErrorReason.EngineStopped`), so the person is never blind: a remote address, a missing model and the other reasons have a sentence that says it all, and a provider's text is not shown.

## The log of a session failure

The host writes one line to its stderr (`console.warn`, like the other host features) for each session failure and for the first full queue of a session: `speech session <id> failed: code="speech_engine_failed" phase="transcribe" first_call=true call_ms=4021 detail="..." model="local:parakeet-tdt-v3" session_ms=5120 phrases=0`. `phase` is `transcribe` (a phrase closed during the recording), `flush` (the rest at stop) or `queue`; `first_call=true` means the call also loaded the engine, so a failure there is a load failure. There is no audio and no transcript text in it; `detail` is the engine's own message, cut to 200 characters. A failed engine load ends its child process (a failure leaks none) and the next dictation starts a fresh one. Timeouts of the engine: a load may take 60 s and a transcription 30 s (`ChildEngine`); no RPC or socket timeout applies to `speech.audio`, which answers at once.

## The local binding and the port

The binding `TranscribeCppBinding` (protocol `transcribe_cpp`, `packages/core/src/bindings/transcribe-cpp/`) lives in `core` and depends only on the `LocalTranscriber` port (`packages/core/src/LocalTranscriber.ts`: availability, transcribe of PCM16 16 kHz with a language and an abort signal, and the optional `warm(model)`). So core stays browser-safe: nothing the app imports reaches `node:` or `bun:`. The provider `local` and one model per catalogue entry (`local:<model id>`, for example `local:parakeet-tdt-v3`, cost 0) are not in any yaml file: `withLocalSpeech` (`packages/core/src/models/LocalSpeech.ts`) builds them from the catalogue (`packages/core/src/SpeechCatalogue.ts`, the single source) and layers them into whichever model files are loaded (the shipped ones, a profile of `config/profiles/`, custom files), unless those define a provider `local` themselves. So `ai.transcriptions.models` lists every model by its address and name whatever the files are (the `pc-aws-sso` profile, copied before the provider existed, listed none, and Settings > Voice offered nothing; `tests/api/SpeechCatalogueFiles.test.ts` runs the shipped files and every profile), and `speech.status` says which are downloaded; a call for one that is not downloaded is `speech_not_available`. The port takes the model id (`availability(model)`, `transcribe(..., { model, prompt })`; the binding reads the id from the address and `prompt` from the multipart field of that name). The binding reads PCM16 mono 16 kHz WAV only (the codec is `core/Wav`); any other audio is `unsupported_audio_format`. With no engine, the call is `speech_not_available`.

The host implements the port with `ChildEngineDriver` (`ChildEngine.ts`, `DriverTranscriber.ts`): a supervised Bun child (`EngineWorker.ts`, the messages in `EngineProtocol.ts`) that loads `transcribe-cpp` through koffi on the CPU backend (the GPU only when a session asks, see "Session options"). The engine holds one model at a time: a call for another model unloads the loaded one and loads that one. The child exits after `keep_loaded_s` seconds idle (default `SPEECH_DEFAULT_KEEP_LOADED_S`, 15 minutes) and when the host stops. `createLocalSpeech({ dataDir, engineDir? })` builds the driver and the model manager; the API server gives them to the host (`localTranscriber`, `speech: { models, dataDir }`, [HOST.md](HOST.md)). Warm start: `speech.start` with a local address calls `warm(model)` of the port after it set the engine settings, in the background and never awaited. `DriverTranscriber.warm` queues behind the other calls and loads the model (the worker also runs its warm-up decode), so the first phrase does not pay the load. A remote address never warms. A warm failure (model file missing, load error) is not a session failure: `warm` resolves, the failed load leaves no engine, and the first decode reloads and reports the `SpeechError` (`speech_engine_failed`). A second warm of the loaded model and setting loads nothing. Tests use a fake engine (`FakeEngine.ts`) and no network.

## The bundled engine

The engine is bundled, not downloaded. `transcribe-cpp` 0.6.0 and `koffi` are pinned in `packages/host/package.json`; the platform packages `@transcribe-cpp/<target>` are optional dependencies, so a build installs the one for its platform. A compiled program embeds JavaScript only, so the engine ships as plain files in a resource folder, `<resources>/speech-engine/<platform>-<arch>/`, written by `scripts/PackageEngine.ts` (a `node_modules` tree plus `worker.js`). The same step is the build check: it fails and names the package or native file when one is missing. The driver finds the folder from the `engineDir` option, then `AGENT_HARNESS_ENGINE_DIR`, then the managed runtime layout, then `node_modules` in development. In a compiled sidecar the child is the sidecar itself started with `BUN_BE_BUN=1`. The packaging step, the layout and the Windows notes: [COMPILED_BUILD.md](COMPILED_BUILD.md), "The bundled speech engine". Nothing downloads the engine at run time.

## The models

Only the models are downloaded, and only after the person agrees. The catalogue (`MODEL_CATALOGUE` in `Catalogue.ts`) holds six local models. Each is a Q8_0 GGUF file of the `handy-computer` conversions on Hugging Face at a pinned immutable revision (a commit, never `main`), with its size and SHA-256 (read from the Hugging Face tree API, equal to Orca's pins; checked on download). The quality is rated from the mean error rate of Orca's bench of these same files over the languages it measured (`speechQualityOf` in core: up to 8 percent good, up to 20 fair, above poor).

| Id | Name | Quality | Size (bytes) | Languages | Licence | Revision | SHA-256 |
|---|---|---|---|---|---|---|---|
| `parakeet-tdt-v3` (recommended, the default) | Parakeet TDT v3 | good | 739,508,576 | 25 European | CC-BY-4.0 | `85ac09ea` | `5859f779` |
| `whisper-large-v3-turbo` | Whisper Large v3 Turbo | good | 886,381,760 | about 100 | Apache-2.0 (card; upstream MIT) | `5eaf945c` | `b2e30cc2` |
| `parakeet-tdt-v2` | Parakeet TDT v2 | good | 729,574,912 | English | CC-BY-4.0 | `07cee061` | `f0d0e99c` |
| `parakeet-unified-en` | Parakeet Unified EN | good | 731,357,568 | English | NVIDIA Open Model License | `843b1b17` | `4b50b6dd` |
| `nemotron-3.5-asr` | Nemotron 3.5 ASR | fair | 751,094,240 | 28 | OpenMDW-1.1 | `6d44e540` | `b94545b3` |
| `whisper-tiny` (the small option) | Whisper Tiny | poor | 45,981,088 | about 100 | Apache-2.0 (card; upstream MIT) | `6687f30c` | `325b9c79` |

A language list is base codes; the helper `speechLanguageSupported(language, languages)` (core, browser-safe, so the app can grey a model out: "Doesn't support your language") answers: a code or tag counts by its base code; `auto` is supported only by a model with more than one language; `["*"]` means any. The host does not refuse a language on `speech.start` (the engine falls back to its own detection); the check is advice for the app.

`ModelLibrary` keeps one `ModelManager` (one download machine, `ModelDownloadState`, states in `SpeechModelState`) per catalogue model. The machines are independent: several models may download side by side (no queue: the person chooses, each streams to its own part file under `speech/models/<revision>/`), and cancelling or removing one never touches another. A download is checked for size and hash and renamed into place; a failure keeps its reason (`network`, `checksum`, `disk_full`, `unknown`). `speech.download` needs `consent: true` and takes a `model_id` (default `parakeet-tdt-v3`, an unknown id is `invalid_input`); `speech.download_cancel` takes the same `model_id` and removes the partial file; `speech.model_remove` deletes a downloaded file (the engine lets go of it first; for a model that is downloading it cancels instead). With no model, `speech.start` for a local address is `speech_model_missing`; the address `local:<model id>` picks the model of the session. `speech.status` lists every model with its state.

## Session options

`speech.start` takes five options, per session:

| Option | Default | Meaning |
|---|---|---|
| `remove_fillers` | false | Take "um", "uh", "er" and "ah" out as whole words, any case, with the comma after them; a filler that opened a sentence passes its capital on (`removeFillers` in `speech/TextCleanup.ts`, pure) |
| `vocabulary` | none | At most 200 entries `{ term, heard_as? }`. With `heard_as`: whole-word, case-insensitive occurrences of it become `term` (`applyVocabulary`, one pass, the longest phrase wins). Without it, the term is a spelling hint: it goes to the local engine as the `prompt` (never to a remote model) and the worker uses it when the loaded model takes it (`vocabulary` of a model with that feature, else the whisper initial prompt, else nothing) |
| `vad` | `energy` | The voice activity detector: `energy` (`EnergyVad`, a fixed level) or `adaptive` (`AdaptiveEnergyVad`, follows the noise floor). The app setting `dictation.vad` (`energy` or `adaptive`, default `energy`) carries it |
| `early` | `auto` | Early transcription: `auto` (local models only; a remote model never speculates) or `off`. The app setting `dictation.early` carries it. Early transcription is built (see [Early transcription](#early-transcription)) |
| `use_gpu` | false | Try the GPU backend for a local model. On any load failure (an error or a crash) the host loads on the CPU and keeps the reason; `speech.status` `backend` shows `use_gpu`, `active` and `gpu_fallback`. The GPU is not tried again until the setting is turned off and on. Absent means false |
| `keep_loaded_s` | unchanged (900) | Seconds the engine stays loaded while idle, 0 to 86400. Host-wide: the last value wins. 0 unloads right after each phrase |

The vocabulary is applied first, then the fillers (so a `heard_as` may hold a filler word), to every phrase and again to the final text; a phrase left empty is dropped. The engine settings apply to local sessions only. `DriverTranscriber` implements `EngineControl` (`configure`, `backend`, `release`, `engineAvailability`) next to the port.

| State \ event | call (same model, setting) | call (other model or setting) | `warm` (same model, setting) | `warm` (other model or setting) | idle timer | crash | `release(model)` | dispose |
|---|---|---|---|---|---|---|---|---|
| no engine | load, run | load, run | load | load | . | . | . | . |
| loaded | run | unload, load, run | . | unload, load | unload | no engine | unload if the same model | unload |

The AI cleanup of a transcript (a language model rewriting it) is not built: it needs a benchmark report first (the evidence gate in AGENTS.md).

## Voice activity detection, silence guard and noise tags

The cutter (`VadCutter`, `speech/Vad.ts`) turns 100 ms frames into phrases with a detector behind the `Vad` interface. The session option `vad` (setting `dictation.vad`) picks it: `energy` (default, fixed RMS threshold 0.01) or `adaptive`. The default stays `energy`: the replay in [reports/2026-12-17-dictation-vad-adaptive.md](specs/reports/2026-12-17-dictation-vad-adaptive.md) does not justify a change, and neither does the final replay with early `auto` ([reports/2026-12-17-dictation-speed-report.md](specs/reports/2026-12-17-dictation-speed-report.md): the rule of the plan is not met in the noisy room and for the soft speaker, so the default stays `energy`). A real microphone gate is pending. An injected detector factory (tests) wins over the option.

- **Adaptive detector** (`AdaptiveEnergyVad`). The level of a frame is `20 log10(rms)` in dBFS (floor -100). A frame is speech when its level is above `max(minDb, floor + marginDb)`; defaults `marginDb` 12, `minDb` -45, start floor -55. The noise floor is updated only by frames that are not speech and only while no phrase is open (the cutter passes `phraseOpen`): `floor = 0.95 floor + 0.05 level`. Speech never raises it; slow rising noise is followed while idle.
- **Steady-noise escape** (`NoiseEscape`, a cutter option; on for `adaptive` sessions with 10 frames and 4 dB, off for `energy`). When 10 consecutive speech frames of an open phrase stay within 4 dB of each other (a fan or hum; speech varies by syllable), the phrase is closed without that run, and the detector takes the run's level as its floor, so the hum does not keep a phrase open until the 30 s maximum.
- **Silence guard** (`hasAudibleWindow`). A closed phrase with no 30 ms window above -55 dBFS is dropped before the engine: never transcribed, no timing report.
- **Noise tags** (`stripNoiseTags`, in `cleanTranscript`, always on). `[..]`, `(..)`, `*..*` and music notes are removed from the text and the spacing tidied; a phrase of only tags becomes empty and is dropped. Text in other scripts is untouched.

## Early transcription

Early transcription starts a decode before the phrase closes, so the text is ready sooner. It is built for local models only (`EarlyTranscription.ts`, driven by `SpeechService`).

- **When it starts.** An open phrase has had 250 ms of quiet after speech. The service decodes the audio so far, without the quiet tail, and does not wait for it. Later frames keep flowing.
- **The caps.** A snapshot is taken only for a phrase up to 8 s. One decode is in flight at a time: when a decode was discarded but has not ended, no new one starts until it ends. A remote address never speculates (the session stores `local`, fixed at start). Session option `early: off` never speculates.
- **The use rule.** The text is used only if the audio after the snapshot stays quiet through the hangover or the flush at stop: the phrase then is not decoded again. Any frame above the floor plus a margin drops the speculation, and the phrase is decoded as before. A speculation that fails is ignored; the real decode runs and reports its own error.
- **No abort.** The engine worker has no abort message. A discarded speculative decode runs to its end and can delay the next real decode. This is the reason for the caps; no abort message was added.
- **Setting.** `dictation.early` (`auto` or `off`, default `auto`; `auto` means local only) goes on `speech.start` as `early`.
- **Measured (synthetic).** With the stand-in decode time, the replay shows about 300 ms sooner `perceived_ms` p50 for a phrase that closes in quiet (at most about 350 ms: hangover minus 250 ms), with the same text, phrase count and cuts. Speculations that the person talks over are discarded, and the report counts them. See [the report](specs/reports/2026-12-17-dictation-early.md); `bun scripts/SpeechReplay.ts --early` renders it again. The real-engine check is a pending gate (see "Not yet proven").

## Partial drafts

While a phrase is open the host sends a draft of it, so the person sees text before the phrase closes (`PartialTranscription.ts`, driven by `SpeechService`).

- **The event.** `partial` with `run`, `text` and `phrase_seq`: the number the open phrase will get. The `phrase` event with the same `phrase_seq` replaces it. A client shows a partial as a pending pill outside the draft; it is never inserted into the draft.
- **Cadence.** The audio of the open phrase so far is decoded again at most once each second (`SPEECH_PARTIAL_EVERY_MS`, service option `partialEveryMs`; 0 or negative turns it off). The first draft comes one second after the phrase opens.
- **The caps.** A phrase up to 10 s (`SPEECH_PARTIAL_MAX_PHRASE_MS`). None while a real decode is queued or running, or a speculative decode (early transcription) is held. One partial decode in flight at a time, also across a phrase boundary. A result that arrives after the phrase closed, after stop or after cancel is dropped.
- **Local only.** A remote address never gets partials (the session stores `local`, fixed at start).
- **A re-decode, not streaming.** Each partial decodes the whole open phrase again with the same engine call as a phrase. There is no engine streaming (`transcribe-cpp` streaming is not used). The cost grows with the phrase: a 6 s phrase decodes in about 1 s warm, and the engine has no abort, so a partial in flight can delay the real decode of the phrase that closes. The caps above bound this.

## Destination and consent

The setting `dictation.model` holds the address (`<provider>:<model>`); the default is `local:parakeet-tdt-v3` (`DEFAULT_DICTATION_MODEL` in core, built from `DEFAULT_LOCAL_SPEECH_MODEL_ID`, the catalogue's `recommended` model; it was `local:whisper-tiny` before, and a test keeps the default equal to the recommended model). The app stores the model only when the person picks one that is not the default, so a change of the default reaches everyone who never chose; a model stored as `local:whisper-tiny` by the earlier app (no `version` in the stored preferences) was never a choice, because that page offered no other model, so it is read as the default once and the next write drops it. The destination is derived from the address and the stored consent (`Destination.ts`, `Consent.ts`):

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

The `speech.*` methods (`status`, `consent`, `download`, `download_cancel`, `model_remove`, `start`, `audio`, `follow`, `stop`) are in [PROTOCOL.md](PROTOCOL.md), "Speech"; the REST routes in [API_SERVER.md](API_SERVER.md), "Speech"; the client in [CLIENT_SDK.md](CLIENT_SDK.md). `speech.audio` is a WebSocket request only. CLI: `agha speech status [--model]` (the model table), `speech download [<model-id>] --consent`, `speech download-cancel [<model-id>]`, `speech remove <model-id>`, `speech consent <address> [--revoke]` ([CLI.md](CLI.md)).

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

Settings > Voice shows whether the local engine can run, the Transcription model picker (fed by `ai.transcriptions.models`), the line that says where the audio goes, the consent button for a remote address, the model download (the table of `speech.status` `models`), the language, the microphone, the switch "Insert text while speaking" and the shortcut. The composer button is one named state (`features/dictation/ButtonState.ts`, a pure decision with a table). Hidden: the host has not answered yet, the capability is not resolved or is unavailable for a microphone reason, or this OS and architecture have no engine build. Ready: the local engine and model are ready, or the address is remote and the person consented; the button records. Setup: the engine is missing from this install, the local model is not downloaded, is downloading or failed, or a remote address needs consent; the button is drawn quiet (a muted microphone with a tooltip that says what is missing, with the progress while downloading) and a click opens Settings > Voice and records nothing. The chord is Ctrl+Alt+V (a tap toggles, a hold is push to talk). See [APP.md](APP.md).

### Voice preference settings

`dictation.live_text`, `dictation.vad` and `dictation.early` live in the voice preferences of the app (`VoicePrefs.ts`: `liveText`, `vad`, `early`). A missing or unknown stored value reads as the default (`true`, `energy`, `auto`). They are read when a recording starts (`voice()` of the controller; `vad` and `early` go on `speech.start`), so a change applies to the next recording. Settings > Voice has a switch for the first and a choice for each of the others: "Speech detector" (Fixed level, Adapts to room noise) and "Early transcription" (Automatic, Off), with a line that says early transcription is local only.

### Live insertion in the composer

A recording has one capture mode (`LiveMode` in `DictationState.ts`, kept in the Listening and Stopping states): Live or Buffer. The setting `dictation.live_text` (default `true`) picks it. It is stored in the voice preferences of the app (`liveText`, `VoicePrefs.ts`), is read when a recording starts (`voice()` of the controller), and a change applies to the next recording. The switch is in Settings > Voice.

| | Live (`dictation.live_text` on) | Buffer (off) |
|---|---|---|
| A phrase arrives | inserted into the draft at once, at the end of the text this recording inserted (the first one at the caret of the start) | queued |
| Stop | the draft already holds the phrases; the final adds only the rest the engine heard after them (nothing when there is none) | the whole final text is inserted at the mapped caret |
| Cancel | the inserted text stays (no undo) | nothing was inserted |
| Edit by the person | the inserted range follows the edit; the next phrase still goes after it | the edit is logged for the caret |
| Draft cleared, or another session open | falls back to Buffer: later phrases wait, and at the end the text goes to the clipboard | same: the clipboard |

The controller (`DictationController.ts`) runs the reducer effect `InsertPhrase` through `onInsert(text, at)` and answers with the real range (`PhraseInserted`). The commit target (`CommitTarget.ts`, `insertLive`) inserts with the same space rules as a commit and does not count its own insert as an edit of the person. A phrase `onInsert` cannot place (session changed, draft cleared) goes to `onCommit` (the clipboard) and the recording continues as Buffer. The hook feeds the machine: `draftEdited`, `draftCleared` and `sessionChanged`.

The view of the controller has `interim`, the open phrase of a Live recording that is not in the draft. A `partial` event sets it, a `phrase` or `final` event clears it, and the composer draws it as a pending pill (`InterimPill.tsx`) outside the draft.

### Replay and measured effect

`bun run replay:speech` (`scripts/SpeechReplay.ts`) replays synthetic clips through the real `SpeechService` with a fake clock and writes the reports in `docs/specs/reports/`; `--vad adaptive`, `--early` and `--final` render the comparisons. Before and after of the whole plan, with the defaults decision: [specs/reports/2026-12-17-dictation-speed-report.md](specs/reports/2026-12-17-dictation-speed-report.md). Warm start: `speech.start` on a local address calls `warm(model)` on the port, so the first phrase does not wait for the load. Defaults: `dictation.live_text` true, `dictation.vad` `energy`, `dictation.early` `auto`.

## Not yet proven (device gates)

Automated tests use fakes. A person must still run these:

- Faster dictation (pending live gates of [the speed report](specs/reports/2026-12-17-dictation-speed-report.md)): a real microphone in real room noise (adaptive against energy); the composer in WebView2 (live insertion, pending pill, cancel); the real engine with early transcription and partial drafts (the cost of a discarded speculation); the compiled sidecar; macOS and Linux.
- Each platform (Windows x64, macOS arm64 and x64, Linux x64 and arm64) loads the bundled engine and transcribes a spoken sentence.
- Each catalogue model other than Whisper Tiny loads in transcribe-cpp 0.6.0 and transcribes (Orca pinned these files for 0.4.x; the hashes and sizes are verified against Hugging Face, the load is not; Nemotron and Parakeet Unified are the least proven).
- The GPU path (`use_gpu`): the tests use a stub worker; a real Vulkan or Metal load, its fallback to the CPU on a failing driver, and a native crash during a GPU load need a device. Only the CPU backend is measured (see the spike).
- The spelling hints (`vocabulary` terms without `heard_as`): whether the loaded model takes them is read from `model.supports("vocabulary")` and `supports("initial_prompt")`; it needs a real model to see an effect.
- macOS: the unsigned `.dylib` question (library validation) in a signed build.
- Windows: an update replaces the engine files after the app quit.
- One real remote run (host A to a real server B).
- The compiled sidecar: the spike measured on Windows x64 that a child of the compiled program loads the engine from the resource folder; macOS and Linux are inferred. The sidecar entry still needs the plugin modules passed in (the gap in [APP.md](APP.md), "Building the sidecar").

## Live proof

**In the UI, with a fake microphone.** `scripts/DictationLive.ts` (opt-in, not a test, not in a golden tier) drives the app in Edge (the WebView2 engine, `msedge` channel of Playwright) against a running host: it opens a new session, checks the mic button, presses it with a fake audio device that plays a wav (`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-audio-capture`), checks that the transcript lands in the composer, and checks Settings > Voice (Parakeet TDT v3 listed, selected by default, selectable). `--scenario failure` expects the failure toast with its cause and the log path instead. It saves a screenshot per step and stops only its own browser. Setup (all in a temp folder, never your app data): build the host with `bun scripts/BuildSidecar.ts apps/agent-harness-api/src/Sidecar.ts <tmp>/host.exe --minify --worker plugins/extractors/src/Worker.ts`; `bun scripts/PackageEngine.ts <tmp>/res`; copy a model into `<tmp>/data/speech/models/<revision>/`; start `host.exe` with `AGENT_HARNESS_DATA_DIR`, `AGENT_HARNESS_ENGINE_DIR=<tmp>/res/speech-engine/<platform>-<arch>`, `AGENT_HARNESS_LAUNCH_TOKEN=agha_launch_<16 to 128 letters or digits>`, `AGENT_HARNESS_PLUGINS=apps/agent-harness-api/resources/plugins.desktop.yaml`, `AGENT_HARNESS_MODEL_LABS` and `AGENT_HARNESS_MODEL_PROVIDERS` (config/model_*.yaml: a host with no model files has no `local` provider and answers "no provider 'local' in the catalogue"), `AGENT_HARNESS_CORS_ORIGINS=<app origin>` and `--port <free port>`; start the app with `AGENT_HARNESS_DEV_PORT=<free port> bun run dev` in `apps/agent-harness-app`; then `bun scripts/DictationLive.ts --app http://localhost:<dev port> --api http://127.0.0.1:<port> --token <the launch token> --wav <16 kHz mono wav> --shots <folder>`. It does not drive the Tauri shell (a second shell needs its own build and managed owner).

The opt-in test `tests/api/SpeechLive.test.ts` runs the real engine and the pinned model on a sample file. It is skipped unless the env var `AGENT_HARNESS_LIVE_SPEECH_SAMPLE` names a PCM16 mono 16 kHz WAV. It uses a temporary data dir. It is outside the golden tiers. The result of the run: [specs/reports/2026-12-16-dictation-live-proof.md](specs/reports/2026-12-16-dictation-live-proof.md).

`AGENT_HARNESS_LIVE_SPEECH_MODEL=<catalogue id>` runs the same test with another local model (default `parakeet-tdt-v3`); it downloads that model with consent into the temp folder. The four NVIDIA models are measured in [specs/reports/2026-12-16-parakeet-live-proof.md](specs/reports/2026-12-16-parakeet-live-proof.md).
