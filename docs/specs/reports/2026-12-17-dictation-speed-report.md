Status: Measured (synthetic clips, stand-in latency; live gates pending): before and after of the [faster dictation plan](../2026-12-17-faster-dictation-plan.md), steps d0 to d7. The default detector stays `energy` by the rule of plan section 8.

# Dictation speed: before and after

Rendered by `bun scripts/SpeechReplay.ts --final` from [the raw data](data/2026-12-17-dictation-speed-report.json). Do not edit by hand.

## Method

- Synthetic clips generated in code (speech-like tone bursts over a noise floor, a hum in one scenario), 20 seeds per scenario, through the real `SpeechService` with a fake clock and a stand-in decode time of 300 ms + 150 ms per second of phrase audio, event time 0 ms. Clocks, WER and cut counts are those of the [baseline](2026-12-17-dictation-speed-baseline.md).
- Before: `EnergyVad`, early transcription off. After: early `auto` on a local address, with `energy` and with `adaptive` (settings `dictation.early`, `dictation.vad`).
- Text appears in the composer while the person speaks (setting `dictation.live_text`) and the phrase being spoken shows as a pending pill (event `partial`). Both are app behaviour and are not measured by this replay; they need the live gates below.

## Results (milliseconds, phrases that hold a word)

| Scenario | Configuration | perceived_ms p50 | perceived_ms p95 | False cuts | Missing cuts | WER mean |
|---|---|---|---|---|---|---|
| quiet-room | before (energy, early off) | 1215 | 1245 | 0 | 0 | 0 |
| quiet-room | after (energy, early auto) | 915 | 945 | 0 | 0 | 0 |
| quiet-room | after (adaptive, early auto) | 930 | 945 | 0 | 0 | 0 |
| noisy-room | before (energy, early off) | 1245 | 1770 | 0 | 20 | 0 |
| noisy-room | after (energy, early auto) | 945 | 1470 | 0 | 20 | 0 |
| noisy-room | after (adaptive, early auto) | 1245 | 1415 | 0 | 35 | 0 |
| soft-speaker | before (energy, early off) | 1185 | 1215 | 0 | 0 | 0.005 |
| soft-speaker | after (energy, early auto) | 885 | 915 | 0 | 0 | 0.005 |
| soft-speaker | after (adaptive, early auto) | 900 | 930 | 0 | 0 | 0 |
| hum-after-speech | before (energy, early off) | 885 | 1245 | 0 | 20 | 0 |
| hum-after-speech | after (energy, early auto) | 885 | 945 | 0 | 20 | 0 |
| hum-after-speech | after (adaptive, early auto) | 660 | 945 | 0 | 0 | 0 |
| short-pauses-in-sentence | before (energy, early off) | 1350 | 1380 | 0 | 0 | 0 |
| short-pauses-in-sentence | after (energy, early auto) | 1050 | 1080 | 0 | 0 | 0 |
| short-pauses-in-sentence | after (adaptive, early auto) | 1050 | 1080 | 0 | 0 | 0 |

## Gain per scenario (perceived_ms p50, before against after with energy)

- quiet-room: 1215 to 915 (300 ms sooner).
- noisy-room: 1245 to 945 (300 ms sooner).
- soft-speaker: 1185 to 885 (300 ms sooner).
- hum-after-speech: 885 to 885 (0 ms sooner).
- short-pauses-in-sentence: 1350 to 1050 (300 ms sooner).

## Defaults decision

Rule (plan section 8): adaptive becomes the default only if it has no more false cuts and no more missing cuts than energy, WER mean is not worse, and perceived_ms p95 is not worse, in every scenario. Both arms use early `auto`.

- quiet-room: false cuts 0 (energy) against 0 (adaptive); missing cuts 0 against 0; WER mean 0 against 0; perceived_ms p95 945 against 945: rule met.
- noisy-room: false cuts 0 (energy) against 0 (adaptive); missing cuts 20 against 35; WER mean 0 against 0; perceived_ms p95 1470 against 1415: rule not met.
- soft-speaker: false cuts 0 (energy) against 0 (adaptive); missing cuts 0 against 0; WER mean 0.005 against 0; perceived_ms p95 915 against 930: rule not met.
- hum-after-speech: false cuts 0 (energy) against 0 (adaptive); missing cuts 20 against 0; WER mean 0 against 0; perceived_ms p95 945 against 945: rule met.
- short-pauses-in-sentence: false cuts 0 (energy) against 0 (adaptive); missing cuts 0 against 0; WER mean 0 against 0; perceived_ms p95 1080 against 1080: rule met.

Result: the rule is not met in every scenario, so `dictation.vad` stays `energy` (`adaptive` is a setting).

## Other defaults

- `dictation.live_text` is on by default: cancel keeps text already inserted, the interim text is a pending pill outside the draft, and the setting turns it off.
- `dictation.early` is `auto`: it speculates only on a local address, capped (phrase up to 8 s, one decode in flight), with no abort message to the engine worker. The text and the phrases are those of early off (see the [early report](2026-12-17-dictation-early.md)).

## Pending live gates (not run by this report)

- Real microphone and real room noise (adaptive against energy).
- Live WebView2 run of the composer (live insertion, pending pill, cancel), done by the orchestrator.
- Real-engine early and partial run: the cost of a discarded speculation on the one-decode-at-a-time engine.
- Compiled sidecar run (bundle safety of the warm start and the engine worker).
- macOS and Linux.
