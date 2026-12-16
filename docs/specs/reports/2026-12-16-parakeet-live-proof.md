# Parakeet and Nemotron live proof: the four NVIDIA models of the catalogue run on the real engine

Status: Measured on 16 Dec 2026 on one Windows x64 machine (CPU backend, plain Bun process, development install). All four NVIDIA models of the catalogue (`parakeet-tdt-v3`, `parakeet-tdt-v2`, `parakeet-unified-en`, `nemotron-3.5-asr`) download with the real `ModelManager` (size and sha256 verified), load in `transcribe-cpp` 0.6.0 and pass the opt-in live test on the JFK clip (WER 0.000 on every whole-file path and on the session paths) and on a second, synthetic sample. No catalogue claim is contradicted, so the catalogue is unchanged. Not measured: other OSes, GPU, long audio, noisy or accented speech, non-English, human speech other than the JFK clip.

Answer to "did you try Parakeet?": before this report, no. Only Whisper tiny had been loaded (see [the Whisper tiny proof](2026-12-16-dictation-live-proof.md)). Now yes.

The test is `tests/api/SpeechLive.test.ts` (opt-in, not a golden tier). New in this step: `AGENT_HARNESS_LIVE_SPEECH_MODEL` (catalogue id, default `whisper-tiny`), optional `AGENT_HARNESS_LIVE_SPEECH_REFERENCE` and `AGENT_HARNESS_LIVE_SPEECH_PHRASE` for another sample, three warm runs, the peak working set of the engine child, and the download time. The assertions are unchanged: WER <= 0.2 and the key phrase on every path.

```
AGENT_HARNESS_LIVE_SPEECH_MODEL=parakeet-tdt-v3 AGENT_HARNESS_LIVE_SPEECH_SAMPLE=<temp dir>/jfk.wav bun test tests/api/SpeechLive.test.ts
```

## Samples

| Sample | Facts |
|---|---|
| JFK clip | `jfk.wav`, 11.0 s, 16 kHz mono PCM16, 352078 bytes, sha256 `59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e` (checked), public domain (US federal government work), from `ggml-org/whisper.cpp` `samples/`. Reference: "And so my fellow Americans, ask not what your country can do for you, ask what you can do for your country." |
| Second sample | Synthetic speech, 20.5 s, 16 kHz mono PCM16, made on this machine with the Windows voice "Microsoft David Desktop" (System.Speech) from the Gettysburg Address (public domain text). It is not a human recording: it has a clean, regular voice. A free human WAV was not easy to get: whisper.cpp ships only `jfk.wav`/`jfk.mp3`, no `ffmpeg` is installed to convert FLAC/MP3 and the Wikimedia Commons search was busy. Phrase checked: "conceived in liberty and dedicated to the proposition". |

All files lived in a new temp folder outside the repository and were read as data only. The temp folder and every downloaded model were deleted at the end.

## Model facts

| Model | File (Q8_0) | Size (bytes) | Size check | sha256 check | Licence in catalogue |
|---|---|---|---|---|---|
| parakeet-tdt-v3 | `parakeet-tdt-0.6b-v3-Q8_0.gguf` | 739508576 | equal | equal | CC-BY-4.0 |
| parakeet-tdt-v2 | `parakeet-tdt-0.6b-v2-Q8_0.gguf` | 729574912 | equal | equal | CC-BY-4.0 |
| parakeet-unified-en | `parakeet-unified-en-0.6b-Q8_0.gguf` | 731357568 | equal | equal | NVIDIA Open Model License |
| nemotron-3.5-asr | `nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf` | 751094240 | equal | equal | OpenMDW-1.1 |
| whisper-tiny (baseline) | `whisper-tiny-Q8_0.gguf` | 45981088 | equal | equal | Apache-2.0 |

`ModelManager` refuses to mark a model ready unless the size and the sha256 match the catalogue; all five reached `ready`, so the check passed. The licence text on each Hugging Face card was not re-read in this step.

Engine: `transcribe-cpp` 0.6.0, `@transcribe-cpp/win32-x64-cpu-vulkan` 0.6.0, `koffi` 3.5.0, CPU backend, Bun 1.4.5, Windows 11 x64. No load error for any model: no newer engine version was needed, none was tried.

## Per-model results, JFK clip (11 s)

Download: real `ModelManager.download(true)`, into a temp data dir, polled every 2 s (so times have a resolution of 2 s). "First call" is the `AiClient.transcribeWire('local:<id>')` call that starts the engine child and loads the model, plus the transcription. "Load" is first call minus the warm time (an estimate). Warm: three further calls of the same file. Peak: `PeakWorkingSet64` of the engine child (Windows), read after the warm runs.

| Model | Download | First call (load + transcribe) | Load (est.) | Warm 1 / 2 / 3 | Peak RSS of the child | REST | Session (local) |
|---|---|---|---|---|---|---|---|
| parakeet-tdt-v3 | 16 s, 44 MB/s | 3.8 s | 2.4 s | 1.42 / 1.55 / 1.41 s | 1246 MB | 1.5 s | 1.7 s |
| parakeet-tdt-v2 | 14 s, 50 MB/s | 2.5 s | 1.1 s | 1.43 / 1.43 / 1.43 s | 1202 MB | 1.6 s | 1.5 s |
| parakeet-unified-en | 14 s, 50 MB/s | 2.6 s | 0.5 s | 1.72 / 2.08 / 2.51 s | 1204 MB | 1.6 s | 2.3 s |
| nemotron-3.5-asr | 16 s, 45 MB/s | 2.8 s | 1.1 s | 1.66 / 1.77 / 1.62 s | 1283 MB | 1.5 s | 2.0 s |
| whisper-tiny (baseline) | 2 s, 22 MB/s | 1.1 s | 0.6 s | 0.54 / 0.60 / 0.52 s | 210 MB | 0.6 s | 1.4 s |

Warm time is about 0.13 to 0.19 of the audio length for the NVIDIA models (about 5 to 8 times faster than real time on the CPU) and 0.05 for Whisper tiny. Load estimates vary by run (the first call also pays the child start and the page-in of 740 MB). The warm time of `parakeet-unified-en` rose across its three runs (1.72 to 2.51 s); it was not investigated.

Word error rate (lower case, punctuation removed) and the verbatim texts on the JFK clip. All paths of a model gave the same WER; the whole-file path (AiClient and REST) text is shown, then the session text where it differs.

| Model | WER AiClient / REST / session / two-host session | Whole-file text (verbatim) |
|---|---|---|
| parakeet-tdt-v3 | 0 / 0 / 0 / 0 | "And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country." |
| parakeet-tdt-v2 | 0 / 0 / 0 / 0 | "And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country." |
| parakeet-unified-en | 0 / 0 / 0 / 0 | "And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country." |
| nemotron-3.5-asr | 0 / 0 / 0 / 0 | "And so my fellow Americans ask not what your country can do for you ask what you can do for your country." |
| whisper-tiny (baseline) | 0 / 0 / 0.091 / 0.091 | "And so my fellow Americans ask not what your country can do for you ask what you can do for your country." |

Session texts (the cutter splits the clip into three phrases, "And so my fellow Americans." / "Ask not." / the rest, and the final text joins them):

| Model | Session text (verbatim) |
|---|---|
| parakeet-tdt-v3, v2 | "And so, my fellow Americans. Ask not. What your country can do for you, ask what you can do for your country." |
| parakeet-unified-en | "And so, my fellow Americans. Ask not. What your country can do for you, ask what you can do for your country." |
| nemotron-3.5-asr | "And so my fellow Americans. Ask not. What your country can do for you? Ask what you can do for your country." |
| whisper-tiny | "And so my fellow Americans. As not! What your country can do for you as what you can do for your country." |

The two-host paths (host A sends the phrases to host B's real engine) gave the same text as the local session for all four models. The phrase cutter still splits "Ask not" from the rest, but the NVIDIA models transcribe the short phrase "Ask not." correctly, where Whisper tiny hears "As not!". This is the finding of the first report seen from the model side: the cutter is the same, and the larger models cope with it.

## Per-model results, second sample (synthetic, 20.5 s)

Whole-file and session paths only (the two-host test is skipped for another sample). WER against the Gettysburg text. The three "Fourscore" results count "Fourscore" (one word) against "Four score" (two words in the reference): that is one substitution and one deletion, 2 of 54 words.

| Model | WER AiClient / REST / session | Warm 1 / 2 / 3 | Peak RSS | Text differences from the reference |
|---|---|---|---|---|
| parakeet-tdt-v3 | 0.037 / 0.037 / 0.000 | 3.39 / 3.04 / 3.15 s | 1300 MB | "Fourscore" (whole file); session "Four score" exact |
| parakeet-tdt-v2 | 0.037 / 0.037 / 0.037 | 2.48 / 2.34 / 2.71 s | 1255 MB | "Fourscore" |
| parakeet-unified-en | 0.056 / 0.056 / 0.037 | 2.83 / 2.86 / 2.59 s | 1261 MB | "Fourscore"; whole file drops the word "Now" ("...created equal we are engaged..."); the session has it |
| nemotron-3.5-asr | 0.000 / 0.000 / 0.000 | 3.28 / 3.94 / 3.44 s | 1332 MB | none (it drops commas but keeps every word) |
| whisper-tiny (baseline) | 0.019 / 0.019 / 0.019 | 0.83 / 0.80 / 0.76 s | 227 MB | "are fathers" for "our fathers" |

Verbatim whole-file texts are in the test logs of the run; the differences above are complete (every other word matched).

## Streaming and partial text

The engine API has a streaming mode: `session.stream({ commitPolicy: "stable_prefix" })`, `stream.feed(chunk)`, `stream.text` giving `{ committed, tentative }`, and `finalize()`. Its README names moonshine, parakeet and voxtral as the "streaming families". The current worker does not use it. `EngineWorker.ts` calls only `session.run(pcm, options)` (one whole phrase in, one final text out). So in this step no model reported partial or tentative text through the harness; `parakeet-unified-en` and `nemotron-3.5-asr` ("made for live streaming") ran as ordinary phrase-at-a-time models. Whether `stream()` works on these models, and what it would give for live partial text, was not tried (not rebuilt, as asked).

## audio.cpp check (metadata only)

The Hugging Face repository `audio-cpp/audio.cpp-gguf` (tree of `main`, 801 entries) publishes one Parakeet folder, `Parakeet-TDT-0.6B-v3-GGUF`: `parakeet-tdt-0.6b-v3-q8_0.gguf` 915735472 bytes, `parakeet-tdt-0.6b-v3-f16.gguf` 1255386048 bytes, and two `-legacy` variants (q8_0 915735760, f16 1255386336). It also has `Nemotron-3.5-ASR-Streaming-0.6B-GGUF` (q8_0 930625888, f16 1277716512) and `Canary-180M-Flash-GGUF` (q8_0 249496928). No Parakeet TDT v2 and no Parakeet Unified EN. The Q8_0 Parakeet v3 file is about 176 MB (24 percent) larger than the handy-computer file the catalogue pins (739508576): the catalogue's files are the smaller choice, and they load in `transcribe-cpp`. Nothing was downloaded from audio.cpp.

## Comparison

| Aspect | Result |
|---|---|
| Accuracy, JFK | All four NVIDIA models: WER 0 on every path, even through the phrase cutter. Whisper tiny: WER 0 whole file, 0.091 through the cutter ("As not!", "as what"). |
| Accuracy, second sample | Nemotron best (0.000 on all paths), then v3 / v2 (0.037 whole file, effectively tied; the 0.037 is the "Fourscore" spelling), unified-en (0.056, one dropped word) and tiny (0.019, one wrong word). The sample is synthetic and small: the differences are one or two words and are not statistically meaningful. |
| Speed (warm, CPU) | Whisper tiny 0.5 s for 11 s. NVIDIA models 1.4 to 2.1 s for 11 s (v2 fastest, unified-en slowest and unstable). On the 20.5 s clip 2.3 to 3.9 s. All faster than real time. |
| First call | 2.5 to 3.8 s for the NVIDIA models (child start, load of 740 MB, transcribe) against 1.1 s for Whisper tiny. |
| Memory | The NVIDIA models peak at 1.2 to 1.3 GB of working set in the engine child (the file is 0.73 GB). Whisper tiny 0.21 GB. The child is released after the idle timer. |
| Download | About 14 to 16 s for 730 to 750 MB on this network (44 to 50 MB/s). |
| Size | 0.73 to 0.75 GB each against 46 MB for Whisper tiny. |

## Catalogue claims checked

| Claim | Evidence | Verdict |
|---|---|---|
| All six files load with transcribe-cpp 0.6.0 ("a device gate") | Four NVIDIA models and Whisper tiny load and transcribe on win32-x64 CPU. Whisper large v3 turbo was not run (not in scope). | Holds on win32-x64 CPU for five of six; macOS and Linux not tested |
| Sizes and sha256 of the four models | The manager verified size and sha256 for each download | Holds |
| `parakeet-tdt-v3` is "recommended" ("Accurate and fast in 25 European languages") | WER 0 on JFK, 0.037 on the second sample (a spelling artefact), 1.4 s warm for 11 s. It ties with v2 and is not worse than any model here. English only was tested, so the "25 languages" part is untested. | Not contradicted for English |
| Quality ratings (parakeet v3 5.1, v2 2.8, unified 2.8, nemotron 11.2, tiny 34.9 percent mean error, from Orca's bench) | Two short English clips cannot confirm or contradict a LibriSpeech or FLEURS mean. Whisper tiny was the worst on the cutter path and the NVIDIA models were all at or near 0 on English. Nemotron (the worst of the four by the catalogue number, 11.2) was the best on the second clip; with two clips this is noise, not a contradiction. | Not contradicted, not confirmed |
| "Whisper Tiny ... makes many mistakes" | 0.091 WER through the cutter, one wrong word on the second clip | Consistent |
| "Parakeet Unified EN ... made for live streaming" | Ran as a phrase model; streaming through `stream()` not used or tested. It dropped one word on the second clip's whole-file path. | Untested as streaming; one small accuracy flaw seen |
| Language lists | English only | Not tested |
| Licence fields | Not re-read from the cards | Not verified here |
| Memory (not claimed) | 1.2 to 1.3 GB per NVIDIA model | New fact: a one-line note may help, not a catalogue field today |

No measurement contradicts a catalogue claim with clear evidence, so there is no catalogue commit in this step.

## Findings

1. All four NVIDIA models work with the engine and the harness code as built (AiClient, REST, `speech.*` session, two-host path). No code change was needed for them.
2. The test left its temp data folder (about 720 MB with the model) behind on Windows in the first runs: `rmSync` after `afterAll` could not remove a folder a process still held, and the catch ignores the error. The test now waits 1 s and retries 20 times; a rerun left nothing behind. The folders of the earlier runs were deleted by hand.
3. The 0.6 s hangover cutter splits "Ask not" from the rest on every model, as in the first report. The NVIDIA models are robust to it; Whisper tiny is not. Fixing the cutter is still open and is not part of this step.
4. `parakeet-unified-en` is the slowest and least stable warm model (1.7 to 2.5 s on the clip, rising) and dropped "Now" once on the second clip. One run each; it deserves a longer test before it is recommended for anything.

## Not measured

macOS and Linux, the Vulkan or Metal GPU backends (all runs used the CPU), a compiled sidecar binary, long audio (the longest clip was 20.5 s), noisy, far-field or accented speech, non-English speech (so the language lists of v3 and nemotron are untested), human speech other than the 11 s JFK clip (the second sample is synthetic), the partial-text `stream()` mode, the Whisper large v3 turbo model, an engine newer than 0.6.0, memory under a second concurrent engine, the licence text on the model cards, and the statistical confidence of any difference (one machine, one run per model, three warm runs).
