# audio.cpp spike: a second local engine behind the AI client?

Status: measured on 16 Dec 2026 on one Windows x64 machine (Windows 11 Enterprise 10.0.26300, Bun 1.4.5, CPU backend only). A prebuilt `audiocpp_server` ran a real speech-to-text model and a real text-to-speech model; the repository's own `AiClient` and REST routes called it through the existing `openai` binding with no change to the binding. No structure change was built. Not measured: other operating systems, GPU backends, long audio, a compiled sidecar supervising the server (see "Not measured").

Question from the owner: audio.cpp also does text-to-speech, so should it be the local engine behind our AI client instead of (or beside) `transcribe-cpp`? Context: [DICTATION.md](../../DICTATION.md), [the plan](../2026-12-16-dictation-transcription-client-plan.md), [the engine spike](2026-12-16-dictation-engine-spike.md), [the live proof](../reports/2026-12-16-dictation-live-proof.md).

## Result in short

- **It works end to end, unchanged, through our code.** `AiClient.transcribeWire`, `AiClient.speechWire` and the REST routes `POST /api/v1/ai/audio/transcriptions` and `/audio/speech` all worked against `audiocpp_server` with a provider of protocol `openai` and `base_url` `http://127.0.0.1:<port>/v1`. Speech to text on the JFK clip: word error rate 0.000. Text to speech round trip: the spoken sentence transcribed back to the exact text. No patch to the binding was needed, so there is no binding commit.
- **Recommendation: add audio.cpp as an additional local provider (protocol `openai`, a supervised server), do not replace `transcribe-cpp` now.** Reasons: it is the only way to get local text to speech into the `speech` kind; it costs no new binding; but it needs a new supervisor (a server process, not a Bun child with koffi), it has no Windows arm64 or Linux arm64 prebuilt, it ships no Whisper (its English small models are Moonshine and others), it is pre-1.0 with weekly releases, and the server has no authentication. `transcribe-cpp` stays the default dictation engine (Whisper, in-process child, five targets). See "Recommendation".
- **Findings that matter:** (1) the prebuilt Windows server cannot run Kokoro, the best-known small TTS, because it needs an eSpeak-ng shared library (GPL-3.0) that the release does not carry; PocketTTS Small works. (2) The release has no model manager executable and no UI management: models are plain GGUF files that we download and name in a config. (3) The server ignores `response_format` and `Authorization`. (4) Live transcription needs a model configured with `mode: "streaming"` and a chunked raw-PCM POST; Moonshine tiny sent only a final event, no partial text.

## Binary, models, sample (facts)

| Item | Value |
|---|---|
| Release | `0xShug0/audio.cpp` tag `v0.9.8-mr3-acemusic` (13 Dec 2026, marked Latest). Releases come about weekly (v0.9.1 on 7 Oct to v0.9.8 on 8 Dec 2026) |
| Asset | `audio-v0.9.8-mr3-acemusic-bin-windows-x64-cpu.zip`, 39,354,116 bytes |
| Asset sha256 | `870a47a2aab40366185d53fa5b1863f956902b80aa8b25c3de1006a75fdd8888` (computed here; the same value is the GitHub asset digest; the release publishes no separate checksum file) |
| Unpacked | 92 MB: `audiocpp_server.exe` 46.1 MB (sha256 `dd8cb3e2521ff3d667da6e39c847c9f5ffed9c9b47630f6c84786e4ccb5440f3`), `audiocpp_cli.exe` 36.5 MB, `audiocpp_gguf.exe` 3.1 MB, the MSVC runtime DLLs (bundled: no redistributable needed), `model_specs/` (1.2 MB of JSON) |
| Build line (`--version`) | `audio.cpp 0.9.8-mr3-acemusic`, git `d6b1e19f` 2026-12-13, Release, msvc 19.44, Windows AMD64, backends: cpu |
| Licence of the software | Apache-2.0 (LICENSE in the zip and the repository) |
| Source build | Not tried: `cmake`, `ninja` and `cl` are not installed on this machine, and no toolchain was installed |
| Handling | Downloaded into a new empty temp folder outside the repository; only `audiocpp_server.exe` was run, bound to `127.0.0.1:18765`, working directory the temp folder, started and killed by PID; no installer or script was run |
| JFK sample | `jfk.wav`, 352078 bytes, sha256 `59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e` (verified), public domain |


| Model | Role | Size | sha256 (matches the Hugging Face LFS oid) | Licence | Used |
|---|---|---|---|---|---|
| `Moonshine-Streaming-GGUF/moonshine-streaming-tiny-q8_0.gguf` (family `moonshine_asr`, English) | speech to text | 60,409,088 | `0f795f14924dbfe40d2ee0e220382c9b23cd9e89064c6ffb97e236d81f1d7020` | MIT (`docs/model_licenses.md`; model card `license:mit`) | yes |
| `PocketTTS-Small-GGUF/english-2m-refl/english-2m-refl-f32.gguf` plus `embeddings/alba.safetensors` (family `pocket_tts_small`) | text to speech, smallest | 46,792,352 plus 522,632 | `aaa47812c03c0de62811fe4abbaaa43718741e911e7dd20bf25f190a0065a5e5`, `ac4d7735dc6b5d0591400660a23e9eace974aa1f4085a5be4a8ea2ddfc4ecce8` | CC-BY-4.0 (attribution required) | yes |
| `PocketTTS-Small-GGUF/english-18m-refl/english-18m-refl-f32.gguf` plus `alba.safetensors` | text to speech, larger | 111,809,536 plus 4,163,992 | `f19bbf172c443ce63aaf22ce2d2fbabf45726cc48694c3c4904e8ec4a8661a3c`, `e1aa12e17245952e044853867deef5e77ec4474df119cbeefa4ed2a3d878a7b1` | CC-BY-4.0 | yes |
| `Kokoro-82M-GGUF/kokoro-82m-q8_0.gguf` (family `kokoro_tts`) | text to speech | 189,550,976 | `9a4ca6176460cdc8c7845b804c0bbe85a4791ee3ffff568a3fdadbb708c63f47` | Apache-2.0 (the eSpeak-ng library it needs is GPL-3.0) | downloaded and verified, but it does not run (see "What did not work") |

All come from the public repository `audio-cpp/audio.cpp-gguf` (revision `main`, no login). The repository card says `license: other`: the licence is per model, in the table `docs/model_licenses.md` of audio.cpp. Whisper tiny is not in audio.cpp (its Whisper support is the `crisperwhisper` family: Whisper large-v3-turbo checkpoints and CrisperWhisper 2.0 large, 1.0 to 3.1 GB for CrisperWhisper, which is non-commercial): not downloaded.

## How the server works (read from its docs, then confirmed)

| Topic | What it is |
|---|---|
| Start | `audiocpp_server --config server.json --no-ui` (flags: `--host`, `--port`, `--backend cpu`, `--threads`, `--idle-unload-ms`, `--max-loaded-models`, `--log-file`). Default host is 127.0.0.1 and port 8080. Ready (`GET /health`) 308 ms after launch with lazy loading |
| Models | Declared in the config: `{id, family, path, task: asr or tts, mode: offline or streaming}`. The request `model` is the config `id`. `lazy_load` loads a model on its first request. A GGUF carries its own spec and sidecar files. The WebUI manager and `POST /v1/models/load` need a build with the native model manager, which this release does not have (`ui_management: false` in `/health`) |
| Model fetch | `audiocpp_model_manager` (not in the release zip) or the WebUI downloads from Hugging Face into `models/`; here the same files were fetched with `curl` |
| Speech to text | `POST /v1/audio/transcriptions`. Multipart (OpenAI style): `model`, `file` (WAV, required), `language`, `prompt` or `text`, `stream`. Or JSON with a server-local `audio` path. Answer `{"text": "...", "timing": {"wall_ms", "audio_duration_ms", "rtf"}}`. Other `response_format` values are accepted and ignored (the answer is always this JSON). WAV only in this build (MP3 and FLAC need an optional frontend module). 24 kHz input was resampled by the server |
| Details | `POST /v1/audio/transcriptions/details`: timestamps and speaker labels where the model has them; `POST /v1/audio/alignments`; `POST /v1/batches/transcriptions` |
| Live speech to text | `POST /v1/audio/transcriptions/live?model=<id>&sample_rate=16000&channels=1&sample_format=s16le`: raw PCM in a chunked body, SSE out (`transcript.text.delta`, `transcript.text.done`, `[DONE]`). The model must be configured with `mode: "streaming"`. `.../live/details` adds `chunking_strategy` (`server_vad`). Idle timeout 30 s, total 600 s by default. Not usable from a browser (half-duplex `fetch`); fine from Bun or Rust |
| Text to speech | `POST /v1/audio/speech` with JSON `{model, input, voice, speed, response_format, seed, options}`. Answer: `audio/wav`, PCM16 mono, 24 kHz for PocketTTS, with headers `X-AudioCPP-Wall-Ms`, `X-AudioCPP-Audio-Duration-Ms`, `X-AudioCPP-RTF`. `response_format: json` returns base64 WAV. MP3 needs an optional module; `pcm`, `opus` and `mp3` all returned WAV here. Streaming speech (`stream_format: sse` or `audio` with `pcm`) needs a model configured with `mode: "streaming"`; on an offline model it answered 500 |
| Other routes | `GET /v1/models` (OpenAI list shape plus `loaded`, `family`, `task`), `GET /v1/audio/voices`, `POST /v1/tasks/run` and `/stream`, `/v1/recipes`, `/v1/audio/speech/live` (speech to speech), unload routes, `GET /openapi.json` |
| Auth | None. The `Authorization` header is ignored; the only guard is the loopback bind (`--host`) and the busy timeout |
| Concurrency | One request at a time per loaded model (busy guard, 503 after 300 s by default); `--idle-unload-ms` unloads resident models; `--max-loaded-models` bounds residency |
| Errors | `{"error": {"message", "type"}}` with 400 `invalid_request_error` for a caller mistake and 500 `server_error` otherwise. A 500 for an unknown voice names the absolute model path |

## Results (measured)

Speech to text, Moonshine tiny Q8_0, JFK clip (11.0 s):

| Measure | Value |
|---|---|
| Server ready after start | 308 ms |
| First transcription (lazy model load plus run), `curl` | 542 ms (864 ms in the first Bun run) |
| Run time inside the server (`timing.wall_ms`) | 386, 526, 511, 404 ms; real-time factor 0.035 to 0.048 (about 21x to 28x faster than real time) |
| Later requests, client side | 313 to 532 ms |
| Word error rate | 0.000 (the text keeps its commas: "And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.") |
| Server memory | idle 9 MB resident; after loading the model and transcribing: resident 130 MB, peak resident 169 MB, private bytes 322 MB |
| Server memory with Moonshine, both PocketTTS models and the streaming session loaded | peak resident 351 to 375 MB (private bytes up to 4 GB committed; resident is the number to read) |

Live route (`moonshine-stream`, `mode: "streaming"`, 110 frames of 100 ms PCM16, Bun `fetch` with a `ReadableStream` body and `duplex: "half"`, no `Expect` header):

| Run | Result |
|---|---|
| Frames sent as fast as possible | `200 text/event-stream`; one event `transcript.text.done` with the exact text (`ttft_ms` 2733, includes loading the streaming session) after 3.35 s total, then `[DONE]` |
| Frames paced at 100 ms (real time) | no partial event; the final event arrived 0.85 s after the last frame (11.85 s total for 11 s of audio); text identical, WER 0.000 |

So the live route works from Bun, but Moonshine tiny gives no partial text; a model that does (for example `voxtral_realtime`, `nemotron_asr`) is far larger and was not tried. Our `speech.*` session cuts phrases with its own energy VAD and calls the client per phrase (WER 0.091 on this clip because of a cut inside "ask not | what"); the live route would move the cutting into the server and avoid that, at the price of a model with streaming support.

Text to speech (3.0 s sentence: "Please send the report to the team tomorrow morning."):

| Model | First request (load plus run) | Warm requests | Audio | Real-time factor warm |
|---|---|---|---|---|
| PocketTTS Small 2m refl (47 MB) | 9.1 s (server wall 8.3 s, 2.72 s of audio) | 0.34 to 0.63 s | WAV PCM16 mono 24 kHz, 122 to 131 kB, 2.4 to 2.7 s | 0.12 to 0.23 |
| PocketTTS Small 18m refl (112 MB) | 9.0 s | 0.9 to 1.75 s | same format, 2.4 to 2.6 s | 0.37 to 0.68 |

The audio differs from request to request (2.72 s, 2.56 s and so on): the output is not deterministic unless `seed` is sent. Round trip: both WAV files went back through `/v1/audio/transcriptions` (Moonshine) and came out as "Please send the report to the team tomorrow morning." (exact, WER 0.000), in 136 to 191 ms. The header check of the WAV: `RIFF`, format 1 (PCM), 1 channel, 24000 Hz, 16 bits.

The cold TTS load (9 s) is large compared with dictation's 0.9 s: a first spoken answer after an idle unload would pause.

## Through our code (the decisive test)

Test: `tests/spikes/AudioCppLive.test.ts`, opt-in (it skips unless `AUDIOCPP_SPIKE_URL` and `AUDIOCPP_SPIKE_SAMPLE` are set; it starts nothing itself, the server and models are the person's, in a temp folder). 5 pass, 0 fail:

```
AUDIOCPP_SPIKE_URL=http://127.0.0.1:<port>/v1 AUDIOCPP_SPIKE_SAMPLE=<temp>/jfk.wav bun test tests/spikes/AudioCppLive.test.ts
```

How the provider is declared: the in-process host loads the shipped catalogue plus a user layer (`models.user.yaml`, [MODELS.md](../../MODELS.md) "The user layer"): one lab `audiocpp`, two cards (audio in and text out; text in and audio out), one provider `{id: audiocpp, protocol: openai, connection: {base_url: "http://127.0.0.1:<port>/v1", attempts: 1, read_timeout: 120}}` and one link per model (`audiocpp:moonshine-tiny`, `audiocpp:pocket-2m`). No credential. The `Openai` provider plugin is the only plugin used; the binding is `packages/core/src/bindings/openai/Binding.ts`, unchanged.

| Call | Result | Needed a change? |
|---|---|---|
| `AiClient.transcribeWire({model: "audiocpp:moonshine-tiny", input_audio: {data, format: "wav"}})` | text matches, WER 0.000, 0.61 s | No. The binding turns the inline audio into a multipart `file` and sends `model`; the extra `timing` object in the answer is accepted (the answer is read for `text`) |
| REST `POST /api/v1/ai/audio/transcriptions` multipart | 200, same text, 0.30 s | No |
| `AiClient.speechWire({model: "audiocpp:pocket-2m", input, voice: "alba"})` | `audio/wav`, 126,764 bytes, 0.85 s; the bytes start with `RIFF` | No. Our binding requires `voice` (OpenAI's shape): `alba` is the packaged PocketTTS voice. Kokoro-style entries use a `default_voice_preset` and would accept any name |
| Round trip: those bytes through `transcribeWire` | "Please send the report to the team tomorrow morning." (exact) | No |
| REST `POST /api/v1/ai/audio/speech` `{model, input, voice, response_format: "wav"}` | 200, `audio/wav`, 122,924 bytes, 0.26 s | No |

Differences between the server and OpenAI's shape that did not matter, and one that may:

- `response_format` is ignored by the server on both routes. Our binding already refuses everything except `json` and `verbose_json` for transcription, so a client never sees plain text or SRT. For speech it passes `response_format` through; an `mp3` request returned WAV with `Content-Type: audio/wav`, and the binding returns the server's content type, so the bytes stay honest.
- `timestamp_granularities[]`, `temperature`, `prompt` and `language` were accepted and had no visible effect (for this model).
- The `GET /v1/models` list has OpenAI's `data[].id` shape, so a provider with `model_source: discovered` (the binding's `discover`) should list the config ids. Not run.
- No authentication: a provider needs no `credential_ref`, and the server accepts any bearer. Anyone on the machine can call it. This is the one design point to fix with the supervisor (random port, loopback only, and ideally a unix socket or a proxy that adds a token; audio.cpp supports `--host unix:<path>`, which Bun `fetch` can use through its `unix` option but our binding does not).

Smallest change needed in our code: **none**. A card and a link per model in the user layer is enough. A later change worth making (not made): a catalogue provider entry in `config/model_providers.yaml` for a supervised local server, whose `base_url` is filled by the supervisor at start.

## What did not work

| Item | Evidence | Consequence |
|---|---|---|
| Kokoro 82M Q8_0 (Apache-2.0) | `POST /v1/audio/speech` answers 500 `Could not load eSpeak-ng; install the shared library or provide its path`. audio.cpp's docs: Kokoro, SanoTTS and Inflect v2 use eSpeak-ng, loaded dynamically, and the default builds do not link it (`AUDIOCPP_STATIC_ESPEAK=ON` builds it in; its runtime packages are GPL-3.0 and opt-in) | The prebuilt Windows CPU server does not give the best-known small English voice. PocketTTS Small (CC-BY-4.0, no phonemizer) is the model that works with no extra library |
| Whisper tiny | not a supported family | the comparison below is Moonshine tiny against Whisper tiny, not the same model |
| `response_format` mp3, opus, pcm | all answered WAV | request WAV only |
| Streaming speech on an offline model | 500 | needs a second config entry with `mode: "streaming"` |
| Models by id (`POST /v1/models/load` with `package_id`), WebUI downloads | `ui_management: false` in this build | the host downloads the GGUF itself (as `ModelManager` does today) and writes the config |
| Source build | no cmake, ninja or MSVC on the machine | not tried; not needed for Windows x64 |

## Comparison with `transcribe-cpp` (same machine, same sample)

The `transcribe-cpp` numbers are from [the live proof](../reports/2026-12-16-dictation-live-proof.md) and [the engine spike](2026-12-16-dictation-engine-spike.md) (not re-measured). The models differ (Whisper tiny Q8_0 against Moonshine tiny Q8_0), so speed and memory compare the two stacks, not the two engines on one model.

| Aspect | `transcribe-cpp` 0.6.0 (Bun child, koffi) | audio.cpp 0.9.8-mr3 (separate server) |
|---|---|---|
| Accuracy on JFK | WER 0.000 through `AiClient` and REST; 0.091 through the `speech.*` session (phrase cuts) | WER 0.000 through `AiClient`, REST and the live route (no phrase cuts) |
| Speed (speech to text) | load about 0.9 s; 7.9 s clip in 0.45 to 0.6 s; JFK path 0.4 to 0.7 s | first request 0.54 s including lazy load; 11 s clip in 0.31 to 0.53 s; server ready in 0.3 s |
| Memory | peak resident about 177 MB for the Bun child (about 50 MB of it is Bun) | peak resident 169 MB for the server with one ASR model; 351 to 375 MB with three models loaded |
| Install size, speech to text | engine 54 MB unpacked (npm 56.8 MB) plus koffi 1.8 MB plus model 46.0 MB: about 102 MB | `audiocpp_server.exe` 46 MB plus 1 MB of runtime DLLs plus model 60 MB: about 107 MB (without the 36.5 MB CLI and the specs). With text to speech add 47 to 112 MB |
| Text to speech | none | yes: PocketTTS Small (CC-BY-4.0) worked; Kokoro needs eSpeak-ng (GPL-3.0 runtime) |
| Process model | no server: a Bun child over a line protocol, supervised by `ChildEngine` (load and request timeouts, restart after crash, idle unload); no port, no network surface | an HTTP server per machine: pick a free port, start, health check, stop; any local process can call it (no auth); needs a supervisor |
| Streaming | none in the API (the host cuts phrases itself) | live route with raw PCM over a chunked POST; partial text depends on the model (Moonshine tiny: final only) |
| Platforms (prebuilt assets) | win32-x64, darwin-arm64, darwin-x64, linux-x64, linux-arm64; no win32-arm64 | Windows x64 (cpu, cpu-portable, vulkan, cuda 12.4 and 13.3, rocm test); macOS arm64 (metal) and x64 (cpu); Ubuntu x64 (cpu, portable, vulkan, cuda, rocm test). No Windows arm64, no Linux arm64 |
| GPU | Vulkan in the same package | separate builds per backend (Vulkan zip 91 MB, CUDA 287 to 476 MB plus a 575 to 607 MB runtime zip) |
| Licence | MIT (engine, koffi); Whisper model Apache-2.0 or MIT | Apache-2.0 (software); per model: Moonshine MIT, PocketTTS CC-BY-4.0, Kokoro Apache-2.0 but GPL-3.0 eSpeak-ng, CrisperWhisper non-commercial |
| Models | Whisper family and others through GGUF; one pinned model in our catalogue | 100+ families (ASR, TTS, voice cloning, music, separation, diarization); Whisper only as large-v3-turbo; no Whisper tiny or base |
| Maturity | 0.6.0 npm package, already integrated, live proof done, packaged | pre-1.0, a release about weekly, fast moving (the Latest tag is a music-model variant); API contract published (`openapi.json`, `server_contract.json`) |
| Needs on Windows | Visual C++ redistributable 14.40 or newer (the installer must check) | none: the MSVC runtime DLLs are in the zip |

## Structure review

What the proof implies for the current structure ([the plan](../2026-12-16-dictation-transcription-client-plan.md)): dictation is a caller of the `transcription` kind, and the local engine is a binding (`transcribe_cpp`) over the `LocalTranscriber` port, run by the host's `ChildEngine`.

### (a) Add audio.cpp as an additional local provider

| Part | Change |
|---|---|
| `openai` binding | None (proved). Optional later: drop the required `voice` for servers that have a default, and a `unix` socket option on the connection |
| `config/model_providers.yaml`, `model_labs.yaml` | A provider `audiocpp` (protocol `openai`) with cards: one ASR card, one TTS card (modalities audio to text, text to audio). Its `base_url` is not fixed: the supervisor fills it (the binding reads it from the provider row when built) |
| Kinds table | `speech` already lists `openai`; `transcription` lists `openai`. Nothing to add. A card must say its output modality `audio` so `speech` finds it |
| New: `LocalServerSupervisor` (host) | Owns the child `audiocpp_server`. Spawn with an argument list (never a shell), `--host 127.0.0.1`, a free port chosen by binding port 0 first and handing the number over (a race window remains; retry on `EADDRINUSE`), the config file it writes itself in the data folder, a minimal environment (as `ChildEngine` does), the data folder as working directory. Health: poll `GET /health` until 200 (0.3 s here) with a start timeout; then a liveness probe. Idle stop: either `--idle-unload-ms` (unloads the models, keeps a 9 MB process) or stop the process after idle (cold start 0.3 s plus a lazy model load of 0.5 s for ASR and 9 s for TTS). Crash restart: restart with back-off and a cap (reuse the `maxRestarts` rule of `ChildEngine`), fail the in-flight request with a retryable error. Stop: kill the process tree by PID on dispose and on host exit; never leave it running (a Windows job object or `taskkill /T` on the PID; the server has no shutdown route). Windows file locks: the process holds an open handle on the model GGUF while loaded and on `audiocpp_server.exe` while it runs, so a model delete or an app update must stop the server first and wait for exit; `ModelManager` must not replace a file in use. Port and token: loopback only; there is no auth, so the supervisor should be the only caller (a unix socket is the safer transport, to prove) |
| `ModelManager`, `Catalogue` | Today one model entry (`WHISPER_TINY`) with url, size and sha256. Generalise to a list with an engine id and a role (`asr` or `tts`), more than one file per entry (PocketTTS needs the GGUF plus `embeddings/alba.safetensors`), a licence line with attribution text (CC-BY-4.0 needs it shown), and per-engine target tables. Keep download with consent and the size and sha256 check |
| `ChildEngine`, `EngineWorker`, `FakeEngine`, `LocalTranscriber` | Unchanged for `transcribe-cpp`. The new provider does not use the port: it is HTTP. `DriverTranscriber` stays for the in-process path |
| `SpeechService`, `speech.*` methods | Unchanged: they call `AiClient.transcribeWire` per phrase with an address, so an `audiocpp:` address already works (the proof is the AiClient call). The live route is an option for later |
| Packaging (`scripts/PackageEngine.ts`) | A second resource folder `speech-server/<platform>-<arch>/` with `audiocpp_server.exe` and its DLLs (about 47 MB on Windows x64), with its licence and a sha256 check at package time (pin the release tag and the asset sha256 above). Models stay a consented download. Windows arm64 and Linux arm64: unavailable (report "not available here") |
| Voice settings plan | The model picker lists models by kind (`ai.transcriptions.models` and a new speech list), shows the licence and attribution, the download size and the destination line ("on this machine"). One new setting: which local engine serves local addresses |
| Text to speech product | No code exists beyond the kind. A `speech` caller (read aloud, voice replies) needs a playback path in the app (decode WAV 24 kHz, play), a voice picker (`GET /v1/audio/voices` returned an empty list for PocketTTS: the voice list comes from the model docs, not the server), and the cold-load pause policy |

### (b) Replace `transcribe-cpp` with audio.cpp

Everything in (a), plus: remove or keep dead the `transcribe_cpp` binding, `ChildEngine`, `EngineWorker`, `LocalTranscriber`, `DriverTranscriber`, `ENGINE_TARGETS`, koffi and the `speech-engine` packaging; migrate the pinned model from Whisper tiny to Moonshine tiny (English only: the current default is multilingual, so non-English users lose dictation unless a multilingual audio.cpp model such as Cohere Transcribe Nano is pinned, at a size not measured here); and lose Windows arm64 and Linux arm64 dictation (the Linux arm64 engine exists in `transcribe-cpp`, not here). The in-process path has no port and no network surface; replacing it with a server widens the attack surface and adds a process to supervise for the feature that must be the most dependable (dictation). Not recommended now.

### Order of changes if the owner accepts the recommendation

1. Decide the transport: loopback port with a generated per-run URL, or unix socket (try `--host unix:<path>` with Bun `fetch` `unix` option on Windows; not proved here).
2. Build `LocalServerSupervisor` (host) with a fake server in tests (spawn, health, port, idle stop, crash restart, stop on dispose, Windows handle release), reusing the `ChildEngine` rules and tests as the model.
3. Generalise `Catalogue` and `ModelManager` to multi-file, multi-engine entries with licence and attribution; pin the audio.cpp release tag and asset sha256 per platform.
4. Add the provider and cards to the shipped catalogue (or write them into the user layer when the engine is ready); keep the `openai` binding as is.
5. Extend `PackageEngine.ts` with the server folder; handle the missing targets as "not available here".
6. Voice settings: an engine and model picker for both kinds, with the licence line.
7. Only then add a `speech` caller (playback, voice choice, cold-load handling) and decide on the live route for dictation.
8. Re-run this spike's test (`tests/spikes/AudioCppLive.test.ts`) per release bump; add a benchmark report before any change to a guarded text.

### Open decisions for the owner

- Is local text to speech wanted for the product (it is the only reason to add this engine)? Without it, `transcribe-cpp` is the smaller and safer path.
- Is PocketTTS Small (CC-BY-4.0, attribution shown) acceptable, given that Kokoro needs a GPL-3.0 library the release does not carry?
- Does the app accept a local HTTP server with no authentication, bound to loopback, or must the transport be a unix socket or token first?

## Not measured

- macOS (Metal, CPU), Linux and Windows arm64: only the release asset list was read; no asset except Windows x64 CPU was downloaded or run.
- GPU backends (Vulkan, CUDA, ROCm): the CPU build only; the server prints that CPU is for portability and testing.
- Long audio (a 30 s window in Whisper, any length in audio.cpp), noisy or accented speech, non-English models, partial text from a larger streaming model, concurrency (two requests at once), model unload and reload cost, `--idle-unload-ms` behaviour, crash of the server mid-request, deleting a model file while the server holds it (the Windows file-lock behaviour is argued above, not tested), the unix socket transport, `GET /v1/models` discovery through the binding, the compiled sidecar starting the server.
- The WebUI and the native model manager (not in the release).
- Quality of the speech: the round trip proves the words are intelligible to Moonshine, not that the voice is pleasant.

## Files

- `tests/spikes/AudioCppLive.test.ts` (opt-in spike test; no change to production code).
- The raw run scripts and the downloads lived in a temp folder outside the repository (`%TEMP%/audiocpp-spike-*`) and were removed.
