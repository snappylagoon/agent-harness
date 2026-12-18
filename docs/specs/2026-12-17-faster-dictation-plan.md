Status: Built (steps d0 to d7; numbers in [the speed report](reports/2026-12-17-dictation-speed-report.md), with [the baseline](reports/2026-12-17-dictation-speed-baseline.md), [the adaptive comparison](reports/2026-12-17-dictation-vad-adaptive.md) and [the early report](reports/2026-12-17-dictation-early.md); how it works: docs/DICTATION.md). Defaults: `dictation.live_text` true, `dictation.vad` `energy` (the section 8 rule is not met), `dictation.early` `auto`. Pending live gates: real microphone, WebView2 run of the composer, real-engine early and partial run, compiled sidecar, macOS and Linux. Faster dictation: text streams into the chat composer while the person speaks. Ideas from freefall's audio code (adaptive voice activity detection, noise escape, silence and noise-tag guard, early transcription) plus two gaps found in agha's own code (no live insertion, no engine warm-up). Steps d0 to d7; seven decisions to confirm in section 10.

# Faster dictation, streamed into the composer: plan — 2026-12-17

Builds on [Dictation through the transcription client](2026-12-16-dictation-transcription-client-plan.md) and [Composer dictation](2026-12-16-composer-dictation-plan.md); how it works today is [DICTATION.md](../DICTATION.md). Evidence: freefall `src/freefall/audio/{vad,utterance,early,voice}.py` (read 2026-12-17); agha `packages/host/src/speech/{SpeechService,Vad,SessionState,TextCleanup,ChildEngine,EngineWorker}.ts`, `apps/agent-harness-app/src/features/dictation/{DictationState,DictationController,Commit,useDictation}.ts`; measurements in [the Parakeet proof](reports/2026-12-16-parakeet-live-proof.md) and [the live proof](reports/2026-12-16-dictation-live-proof.md). Items marked **(U)** are unverified.

## 1. Problem

The person sees nothing in the composer until they stop. Four causes, in order of effect:

| # | Cause | Where (code) |
|---|---|---|
| P1 | **Text is held back until stop.** The host emits one `phrase` event per closed phrase, but the app only queues it (`queuedPhrases`) and inserts everything on `final` (`DictationState.ts:121,134`). The first plan said a phrase is "inserted when the VAD closes it" (composer plan, decision 3); the built behaviour is "at stop". | app |
| P2 | **The engine is cold at session start.** The first call loads the model: 2.5 to 3.8 s for the NVIDIA models, 1.1 s for Whisper tiny (Parakeet proof). Nothing loads when the session opens. **(U: no preload found in `methods/Speech.ts` or `SpeechService.ts`)** | host |
| P3 | **A phrase closes only after 0.6 s of silence**, then waits for the decode (warm decode is 0.13 to 0.19 of the audio length on the CPU, so a 6 s phrase is about 1 s). | host |
| P4 | **Fragile cuts.** The voice detector is a fixed RMS threshold, 0.01. The live proof measured a clip whose noise floor sits on that threshold: "some pause frames count as speech... cut points fragile". A hum can also keep a phrase open to the 30 s maximum. No silence skip and no noise-tag filter (`[BLANK_AUDIO]`, `(coughs)`) exist in `host/src/speech`. | host |

Time the person waits, per phrase: `speech end -> hangover (0.6 s) -> queue -> decode -> event -> [wait for stop] -> insert`. This plan removes the bracketed wait and shortens the others.

## 2. Goal and non-goals

Goal: text appears in the composer as each phrase is decoded, and a draft of the phrase being spoken can show before it is final. The final text equals today's text (no quality loss), and a worse case is never slower than today.

Non-goals: new models, a new engine, cloud streaming, AI cleanup (needs its own benchmark report, DICTATION.md), the voice commands and stop words of the computer-use plan, mobile.

## 3. What we take from freefall, and what we do not

| Freefall idea | Verdict | Where it lands |
|---|---|---|
| Adaptive noise floor (speech must rise 12 dB over a tracked floor, absolute minimum -45 dBFS) | Take the idea | `Vad.ts`: a new `AdaptiveEnergyVad` behind the existing `Vad` interface |
| Steady-noise escape (close a phrase when the sound after speech is steady, 10 dB under the peak, for 0.75 s) | Take the idea | `VadCutter` option |
| Silence guard (no 30 ms window above -55 dBFS: nothing is transcribed) and noise-tag cleaning (`[..]`, `(..)`, `*..*`, `♪`) | Take the idea | `TextCleanup.ts` (`stripNoiseTags`) and a cutter guard |
| Early transcription: start the decode in a short pause, keep it if the person stays quiet, throw it away if they talk | Take the idea, **local engines only** | `SpeechService` (speculative decode, step d5) |
| Partial transcripts: re-transcribe the audio so far every N seconds | Take the idea, measured first | host `partial` event, step d6 |
| A 500 ms hangover (freefall measured shorter cuts words) | **Do not copy.** Our 0.6 s stays until our own replay shows otherwise | step d0 measures it |
| The decision model "is this addressed to me" | Not for dictation (everything is addressed to the composer) | computer-use plan only |
| ONNX engine, cloud STT vendors | Skip: agha has `transcribe-cpp` and the same flagship model | |

## 4. Design

### 4.1 Clocks and measure (step d0 first)

Six facts per phrase, taken in the host with an injected clock (freefall's per-action clocks, simplified):

| Clock | From to |
|---|---|
| `t_speech_end` | last speech frame of the phrase |
| `close_ms` | speech end to phrase closed (the hangover) |
| `queue_ms` | closed to decode start |
| `decode_ms` | decode start to text |
| `event_ms` | text to the app's insert |
| **`perceived_ms`** | **speech end to text in the composer** (the number we improve) |

Reported as p50 and p95 per scenario, plus word error rate (must not rise) and the count of false or missing cuts. Method as freefall's `BENCHMARKS.md`: raw runs committed as JSON, the report rendered from them, a before and after row for each step, seeded offline runs with stand-in latencies plus one real-engine run.

### 4.2 Host

**Warm start (d2).** `speech.start` asks the engine to load the session's model at once, in the background, behind a small port on `LocalTranscriber` (`warm(model)`); the chain does not wait for it except by the first decode. Local addresses only; a remote address warms nothing. Failure to warm is not a session failure (the first decode reports it).

**VAD (d1).** `AdaptiveEnergyVad` keeps a noise floor in dBFS, updated only while no phrase is open (`0.95 * floor + 0.05 * level`, freefall), and calls a frame speech when `level > max(minDb, floor + marginDb)`. Defaults start at freefall's (12 dB, -45 dBFS) and are tuned by the d0 replay, not assumed. The noise escape is a counter in `VadCutter`. The silence guard drops a phrase with no 30 ms window above -55 dBFS before it reaches the engine. The default detector changes only after the replay (section 8) beats `EnergyVad`; until then the old one stays the default and the new one is a setting.

**Early transcription (d5), local only.** State per open phrase:

```
Open --quiet for earlyMs (default 250)--> Speculating(snapshot)
Speculating --speech resumes-------------> Open        (result discarded)
Speculating --hangover reached-----------> Closing(use result) if no new speech since the snapshot
Speculating --stop (flush)---------------> Closing(use result) under the same condition
```

Rule from freefall: talking again is judged stricter than speech is found (a quiet last word still counts), so any frame above the floor plus a small margin drops the speculation. The result is used only if the audio after the snapshot is quiet. **Cost and risk:** the engine decodes one thing at a time through one chain. **(U)** The worker protocol has no abort (`EngineProtocol.ts`, `EngineWorker.ts`), so a discarded speculative decode blocks the next real one until it ends. Mitigation to decide in d5: cap the speculative decode (only phrases up to 8 s), or add an abort message to the worker. This is the reason early transcription comes late and is optional (`dictation.early`: `auto` = local only, `off`; like freefall's `stt_early`).

**Partials (d6).** A new event kind `partial` (`SpeechEventKind` in `core/src/Speech.ts`, with `text` and a `phrase_seq`): while a phrase is open, every `partialEveryMs` (default 1000) the audio of the open phrase is decoded again and sent as `partial`; the next `phrase` for that `phrase_seq` replaces it. Cost grows with the phrase length (a 6 s phrase decodes in about 1 s warm), so partials are capped (phrase up to 10 s; none while a real decode is queued; at most one in flight). **(U)** `transcribe-cpp` may expose real streaming for some models (Parakeet Unified, Nemotron 3.5); d6 starts with a read of its API and a measured comparison before choosing re-decode or streaming.

### 4.3 App (live insertion, d3)

Today: `Listening { run, queuedPhrases }`, insert on `Final`. New named union, one reducer (AGENTS.md rule), no flags:

```
Listening.Live    { run, committed: Span, interim: string }   phrases insert as they arrive
Listening.Buffer  { run, queuedPhrases }                       text is held (see below)
Stopping          { run, ... }
```

| Event | Live | Buffer |
|---|---|---|
| `phrase(text)` | insert at the span end, extend the span, clear `interim` | queue |
| `partial(text)` | set `interim` (drawn as a pending pill, **not** in the draft) | ignore |
| person edits the draft | map the span through the edit (`mapCaret`/`DraftEdit` exist in `Commit.ts`); an edit that touches the span makes it `Buffer`-free: the text is theirs now | as today |
| session changes | go to `Buffer` (cannot insert into another session) | stay |
| draft cleared | go to `Buffer`; the rest goes to the clipboard at the end | stay |
| `final(text)` | nothing to insert if all phrases were inserted; insert only the part not yet in the span | as today (commit queued + final) |
| stale `run` | ignore | ignore |

Space and punctuation rules reuse `needsSpaceBefore` and `needsSpaceAfter` of `Commit.ts` per phrase. The result after `final` must equal today's committed text; a test proves it on the same inputs (section 7).

The interim pill reuses the composer's existing pending UI **(U: confirm the composer's component can show a pill; Orca does)**.

### 4.4 Wire and docs

- New: `SpeechEventKind.Partial` and its `speech.follow` payload; settings `dictation.live_text` (default on after the proof, off until then), `dictation.early` (`auto|off`), `dictation.vad` (`energy|adaptive`).
- Protocol and conformance: `docs/PROTOCOL.md` "Speech", `docs/API_SERVER.md`, `docs/CLIENT_SDK.md`, `tests/conformance/Cases.ts`. A new event kind is a public wire change, so the SDK and the demo backend (`DemoSpeech.test.ts`) follow.
- Settings > Voice: a "Show text as I speak" switch and a status line; i18n keys in every locale file.

## 5. Steps (vertical slices)

Each step is one observable behaviour, with tests and docs. Run scoped tests while building; verify with `bun run golden` only.

| Step | Observable behaviour | Contents | Size |
|---|---|---|---|
| d0 | We can measure and replay | Replay harness: WAV in, 100 ms frames through `SpeechService` with an injected clock and a `FakeEngine` with stand-in latency; clocks of 4.1; baseline report; recorded clips with a transcript for WER; one real-engine run (`SpeechLive.test.ts` pattern) | M |
| d1 | Fewer false and fragile cuts | `AdaptiveEnergyVad`, noise escape, silence guard, `stripNoiseTags`; tables per rule; replay compared with `EnergyVad` | S to M |
| d2 | The first phrase is not slowed by the load | `warm(model)` on the port, `speech.start` calls it for local addresses; tests with a fake that records the call order | S |
| d3 | **Text appears in the composer phrase by phrase** | New app reducer (`Live` and `Buffer`), `Final` reconcile, caret and edit mapping, session change and cleared draft fall back; `dictation.live_text` setting | M |
| d4 | The setting and the status show in Settings > Voice | switch, strings, docs | S |
| d5 | A phrase closes sooner when the person stays quiet | Early transcription (local only), `dictation.early`; abort decision; tests with the fake clock. **Built:** no abort message, caps instead (phrase up to 8 s, one decode in flight, local addresses only); replay in [reports/2026-12-17-dictation-early.md](reports/2026-12-17-dictation-early.md) | M |
| d6 | The phrase being spoken shows as a draft | `partial` event, host throttle, app pill, wire and docs, conformance | M to L |
| d7 | Defaults and report | Choose defaults from d0 numbers, write the report in `docs/specs/reports/`, update DICTATION.md and the golden path map. **Built:** `--final` replay, [reports/2026-12-17-dictation-speed-report.md](reports/2026-12-17-dictation-speed-report.md); `dictation.vad` stays `energy` (rule not met); live gates pending | S |

Order: d0, then d1 and d2 in parallel, then d3 (the largest gain for the least risk), d4, d5, d6, d7. d3 can ship before d5 and d6.

## 6. Expected effect (estimates, to be replaced by d0 and d7 numbers) **(U)**

| Change | Where the gain is |
|---|---|
| d3 | The text of every phrase but the last is in the composer while the person is still speaking; at stop only the open phrase remains. This is the largest change the person sees. |
| d2 | The first phrase loses up to the 2.5 to 3.8 s load if the person speaks longer than that after pressing record; for a short first phrase it removes most of the wait. |
| d5 | At most `hangover - earlyMs` = about 350 ms per phrase, only when the person stays quiet. |
| d6 | The person sees words about once a second instead of after each pause. Costs extra CPU. |
| d1 | Fewer wrong cuts; no direct speed effect except less waiting on hum. |

## 7. Tests

AGENTS.md rules: one behaviour each, tables for the cases of one rule, reuse existing worlds, delete tests of removed behaviour.

| Area | Test (table unless noted) |
|---|---|
| `AdaptiveEnergyVad` | rows: quiet room, noisy room, soft speaker, rising noise, speech after hum; frames in, expected speech flags |
| Noise escape | rows: steady fan after speech closes; syllable-varying speech does not |
| Silence guard and `stripNoiseTags` | rows: `[BLANK_AUDIO]`, `(coughs)`, `*laughs*`, `♪ ♪`, tag inside a real sentence, non-Latin text, only tags |
| Warm start | order test: `start` calls `warm` before the first decode; a warm failure is not a session failure; a remote address never warms |
| Live reducer (app) | transition table: each event of 4.3 in each state, stale run, session change, cleared draft, edit inside the span, edit before the span |
| Reconcile | same phrase lists through old and new path give the same committed text (a property over a small corpus) |
| Early transcription | rows: quiet to the end (used), speech resumes (discarded), stop during speculation, remote (never started), speculative result older than new audio |
| Partial | throttle, one in flight, replaced by `phrase`, none while a real decode is queued |
| Replay (d0) | the six clocks on fixed clips; WER not worse than baseline; no new false cut |

Clips: use our own recordings or the sample files named by `AGENT_HARNESS_LIVE_SPEECH_SAMPLE`. Freefall ships short voice WAVs (MIT) in `tests/fixtures/voice*`, but they are command phrases and a few languages; copying any needs the MIT notice and a look at what each contains **(U)**. Register the new tests in `scripts/golden/path-map.json`.

## 8. Evidence and gates

- None of the guarded texts changes (no system prompt, tool description or note). The evidence gate (AGENTS.md) does not apply to this plan. A report in `docs/specs/reports/` is still the way to justify default changes (d1 default, d3 on by default, d5 on by default).
- Defaults rule: the adaptive detector becomes the default only if, in the replay, it has no more false or missing cuts than `EnergyVad`, WER is not worse, and the perceived time is not worse at p95.
- Dependencies: none new expected. A `warm` call is a change to the engine protocol **(U: confirm it needs a new message or reuses the warm-up path of `EngineWorker.ts`)**. Public wire change: the `partial` event.

## 9. Risks

- **Caret and edit races** in live insertion. The person types while the phrase arrives. Mitigation: the span mapping already exists and is tested; any doubt falls back to `Buffer`.
- **Wasted work blocks real work** (early transcription, partials) because the child decodes one thing at a time and has no abort **(U)**. Mitigation: caps, one in flight, optional switches, and d5 and d6 last.
- **Re-decode drift.** A partial can differ from the final text for the same audio, so the pill can flicker. Mitigation: show it as a draft, replace it on `phrase`, never insert it into the draft.
- **Remote engines.** Early and partial decodes would multiply network cost and send audio twice. Both are local only.
- **One machine.** All current numbers are one Windows x64 CPU run. macOS, Linux, GPU and real microphones are not measured. The report must say so.
- **Freefall is a young project** with thin benchmark evidence; we copy ideas and measure them ourselves.

## 10. Decisions to confirm

1. **Live insertion on by default?** Recommended: yes after d3 passes the replay and one manual run.
2. **Interim text** (d6): pill outside the draft (recommended), or nothing until `phrase`.
3. **Cancel after live insertion.** If the person cancels (Escape) after phrases were inserted, keep the inserted text (recommended: it is already in their draft) or remove it?
4. **Early transcription** (d5): build it, or stop after d3 and d4 and re-measure first?
5. **Abort in the engine worker:** accept a protocol change to cancel a decode, or cap speculative work instead?
6. **Streaming models:** investigate `transcribe-cpp` streaming for Parakeet Unified and Nemotron (d6 start), or keep re-decode only?
7. **Clips:** record our own set for d0, or start from the sample file and freefall's MIT clips?
