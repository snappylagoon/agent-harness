Status: Measured (synthetic clips, stand-in latency): baseline of dictation speed and cut quality with `EnergyVad`, before steps d1 to d7 of the [faster dictation plan](../2026-12-17-faster-dictation-plan.md). No real-engine run and no `event_ms` from the app yet.

# Dictation speed baseline: EnergyVad

Rendered by `bun scripts/SpeechReplay.ts` from [the raw data](data/2026-12-17-dictation-speed-baseline.json). Do not edit by hand.

## Method

- Clips are generated in code from a seed (no recorded audio): each word is a soft speech-like burst (120 to 300 Hz tone with four harmonics, vibrato, a 4 to 5 Hz syllable modulation), over a noise floor. Scenario `hum-after-speech` adds a 100 Hz hum from the end of the last word. Every clip has a script: words with start and end, the gaps and whether each gap must cut.
- The frames (100 ms of PCM16, 16 kHz) go through the real `SpeechService` (start, audio, stop, follow) with a fake clock: frame i is processed at (i+1) x 100 ms. The stand-in `transcribe` finds the phrase in the clip by comparing samples at frame offsets, returns the script words whose centre lies inside it, and advances the clock by its latency: 300 ms + 150 ms per second of phrase audio (an assumption for a small local model, not a measurement). A decode does not delay later frames, so `queue_ms` is 0 by construction.
- Clocks come from the host's `onPhraseTiming` hook (plan, section 4.1): `close_ms` = speech end to phrase closed; `queue_ms` = closed to decode start; `decode_ms` = decode start to text; `event_ms` = fixed stand-in 0 ms (the app is not in the loop); `perceived_ms` = speech end to text, plus `event_ms`. Clocks are taken over phrases that hold at least one word of the script, all seeds pooled, nearest-rank percentiles.
- Detector: EnergyVad (threshold 0.01, hangoverMs 600, minSpeechFrames 2, preRollFrames 1). Seeds: 1 to 20 (20).
- A false cut: a gap inside a sentence that the script says must not cut, but the two words are in different phrases. A missing cut: a gap the script says must cut (between sentences, and the silence at the end of the clip) where the phrase did not close there (for the end: it closed only by the flush at stop). WER: word-level edit distance of the joined text against the script, mean and maximum over seeds.

## Results (milliseconds)

### quiet-room

Normal voice, very low noise floor, two sentences one second apart.

| Clock | p50 | p95 |
|---|---|---|
| close_ms | 600 | 600 |
| queue_ms | 0 | 0 |
| decode_ms | 615 | 645 |
| event_ms | 0 | 0 |
| perceived_ms | 1215 | 1245 |

Phrases: 40 (expected 40). False cuts: 0. Missing cuts: 0. Seeds with a cut error: 0 of 20. WER: mean 0, max 0.

### noisy-room

Normal voice over a fan or street noise whose level wobbles near the energy threshold.

| Clock | p50 | p95 |
|---|---|---|
| close_ms | 600 | 600 |
| queue_ms | 0 | 0 |
| decode_ms | 690 | 1215 |
| event_ms | 0 | 0 |
| perceived_ms | 1245 | 1770 |

Phrases: 33 (expected 40). False cuts: 0. Missing cuts: 20. Seeds with a cut error: 14 of 20. WER: mean 0, max 0.

### soft-speaker

A quiet voice (near the energy threshold) in a quiet room.

| Clock | p50 | p95 |
|---|---|---|
| close_ms | 600 | 600 |
| queue_ms | 0 | 0 |
| decode_ms | 585 | 615 |
| event_ms | 0 | 0 |
| perceived_ms | 1185 | 1215 |

Phrases: 40 (expected 40). False cuts: 0. Missing cuts: 0. Seeds with a cut error: 0 of 20. WER: mean 0.005, max 0.1.

### hum-after-speech

A 100 Hz hum switches on when the person stops speaking and stays on.

| Clock | p50 | p95 |
|---|---|---|
| close_ms | 0 | 600 |
| queue_ms | 0 | 0 |
| decode_ms | 645 | 870 |
| event_ms | 0 | 0 |
| perceived_ms | 885 | 1245 |

Phrases: 40 (expected 40). False cuts: 0. Missing cuts: 20. Seeds with a cut error: 20 of 20. WER: mean 0, max 0.

### short-pauses-in-sentence

Pauses of 200 to 400 ms inside a sentence (must not cut) and one pause over the hangover (must cut).

| Clock | p50 | p95 |
|---|---|---|
| close_ms | 600 | 600 |
| queue_ms | 0 | 0 |
| decode_ms | 750 | 780 |
| event_ms | 0 | 0 |
| perceived_ms | 1350 | 1380 |

Phrases: 40 (expected 40). False cuts: 0. Missing cuts: 0. Seeds with a cut error: 0 of 20. WER: mean 0, max 0.

## Findings

- quiet-room: no cut error and WER 0 in all 20 seeds.
- noisy-room: 0 false cuts and 20 missing cuts (14 of 20 seeds), WER mean 0 and max 0, 33 phrases for 40 expected.
- soft-speaker: 0 false cuts and 0 missing cuts (0 of 20 seeds), WER mean 0.005 and max 0.1, 40 phrases for 40 expected.
- hum-after-speech: 0 false cuts and 20 missing cuts (20 of 20 seeds), WER mean 0 and max 0, 40 phrases for 40 expected.
- short-pauses-in-sentence: no cut error and WER 0 in all 20 seeds.

## Limits

- The clips are synthetic. They test the cutter and the clocks, not speech: a real voice, room and microphone differ, and the word accuracy here only tells whether the cuts kept the words, not how a real engine hears them.
- The latency is a stand-in model, equal for all scenarios, with no first-load time and no queue. The numbers show how cut timing and the stand-in add up; they are not engine speed.
- `event_ms` is a constant: the app (the composer insert) is not in this loop. `perceived_ms` is therefore the host part only.
- No real-engine run is part of this baseline. Steps d1 to d7 compare against these numbers; the real-engine run is a pending live gate (see the speed report).
