Status: Measured (synthetic clips, stand-in latency): early transcription off against `auto` on a local address, same clips and seeds as the [baseline](2026-12-17-dictation-speed-baseline.md), step d5 of the [faster dictation plan](../2026-12-17-faster-dictation-plan.md). The real-engine check is in step d7.

# Dictation early transcription: off against auto

Rendered by `bun scripts/SpeechReplay.ts --early` from [the raw data](data/2026-12-17-dictation-early.json). Do not edit by hand. Method, clocks and limits are those of the baseline report; both runs use `EnergyVad` and start the session with `local` true; the first run sets the session option `early` to `off`, the second to `auto`.

- The numbers are synthetic: the decode time is the stand-in 300 ms + 150 ms per second of phrase audio, so a speculative decode that ran during the hangover saves real time in proportion to the phrase length. The real-engine check is in d7.
- Expected gain: at most hangover minus the early delay (600 ms - 250 ms), about 350 ms per phrase, and only when the person stays quiet. The decode is also hidden only as far as it ends before the hangover does.
- Seeds: 20. A speculation is started when 250 ms of quiet follow speech inside an open phrase. Used: its text became the phrase text. Discarded: the person spoke again, or its text was not for the closed phrase.

## Results (milliseconds, phrases that hold a word, seeds pooled)

| Scenario | Early | perceived_ms p50 | perceived_ms p95 | perceived_ms mean | decode_ms p50 | Started | Used | Discarded | Phrases | WER mean | False cuts | Missing cuts |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| quiet-room | off | 1215 | 1245 | 1218.8 | 615 | 0 | 0 | 0 | 40 | 0 | 0 | 0 |
| quiet-room | auto | 915 | 945 | 918.8 | 615 | 40 | 40 | 0 | 40 | 0 | 0 | 0 |
| noisy-room | off | 1245 | 1770 | 1274 | 690 | 0 | 0 | 0 | 33 | 0 | 0 | 20 |
| noisy-room | auto | 945 | 1470 | 1074 | 690 | 37 | 22 | 15 | 33 | 0 | 0 | 20 |
| soft-speaker | off | 1185 | 1215 | 1189.5 | 585 | 0 | 0 | 0 | 40 | 0.005 | 0 | 0 |
| soft-speaker | auto | 885 | 915 | 889.5 | 585 | 81 | 40 | 41 | 40 | 0.005 | 0 | 0 |
| hum-after-speech | off | 885 | 1245 | 1031.3 | 645 | 0 | 0 | 0 | 40 | 0 | 0 | 20 |
| hum-after-speech | auto | 885 | 945 | 881.3 | 645 | 20 | 20 | 0 | 40 | 0 | 0 | 20 |
| short-pauses-in-sentence | off | 1350 | 1380 | 1344.8 | 750 | 0 | 0 | 0 | 40 | 0 | 0 | 0 |
| short-pauses-in-sentence | auto | 1050 | 1080 | 1044.8 | 750 | 103 | 40 | 63 | 40 | 0 | 0 | 0 |

## Findings

- quiet-room: perceived_ms p50 1215 (off) against 915 (auto), 300 ms sooner; 40 speculations started, 40 used, 0 discarded; text, phrases and cuts unchanged.
- noisy-room: perceived_ms p50 1245 (off) against 945 (auto), 300 ms sooner; 37 speculations started, 22 used, 15 discarded; text, phrases and cuts unchanged.
- soft-speaker: perceived_ms p50 1185 (off) against 885 (auto), 300 ms sooner; 81 speculations started, 40 used, 41 discarded; text, phrases and cuts unchanged.
- hum-after-speech: perceived_ms p50 885 (off) against 885 (auto), 0 ms sooner; 20 speculations started, 20 used, 0 discarded; text, phrases and cuts unchanged.
- short-pauses-in-sentence: perceived_ms p50 1350 (off) against 1050 (auto), 300 ms sooner; 103 speculations started, 40 used, 63 discarded; text, phrases and cuts unchanged.

## Limits

- Synthetic clips and a stand-in decode time. The fake clock does not model the engine's one-decode-at-a-time chain: the engine worker has no abort, so on a real machine a discarded speculation can delay the next real decode. The caps (phrase up to 8 s, one decode in flight, local addresses only) bound that cost; its size is measured in d7 with the real engine.
- A remote address never speculates, so this report has no remote arm.
