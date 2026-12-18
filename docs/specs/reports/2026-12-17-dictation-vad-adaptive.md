Status: Measured (synthetic clips, stand-in latency): `EnergyVad` against `AdaptiveEnergyVad` with the steady-noise escape, same clips and seeds as the [baseline](2026-12-17-dictation-speed-baseline.md), step d1 of the [faster dictation plan](../2026-12-17-faster-dictation-plan.md). The default detector stays `energy`.

# Dictation detector: adaptive against energy

Rendered by `bun scripts/SpeechReplay.ts --vad adaptive` from [the raw data](data/2026-12-17-dictation-vad-adaptive.json). Do not edit by hand. Method, clocks and limits are those of the baseline report; the adaptive run starts its sessions with the session option `vad` set to `adaptive`.

- Energy: EnergyVad. Adaptive: AdaptiveEnergyVad + noise escape (marginDb 12, minDb -45, startFloorDb -55, floorRate 0.05, escapeFrames 10, escapeSpreadDb 4, hangoverMs 600). Seeds: 20.

## Results

| Scenario | Detector | False cuts | Missing cuts | Seeds with a cut error | WER mean | close_ms p50 | close_ms p95 | perceived_ms p50 | perceived_ms p95 |
|---|---|---|---|---|---|---|---|---|---|
| quiet-room | energy | 0 | 0 | 0 of 20 | 0 | 600 | 600 | 1215 | 1245 |
| quiet-room | adaptive | 0 | 0 | 0 of 20 | 0 | 600 | 600 | 1230 | 1245 |
| noisy-room | energy | 0 | 20 | 14 of 20 | 0 | 600 | 600 | 1245 | 1770 |
| noisy-room | adaptive | 0 | 35 | 18 of 20 | 0 | 0 | 600 | 1260 | 1415 |
| soft-speaker | energy | 0 | 0 | 0 of 20 | 0.005 | 600 | 600 | 1185 | 1215 |
| soft-speaker | adaptive | 0 | 0 | 0 of 20 | 0 | 600 | 600 | 1200 | 1230 |
| hum-after-speech | energy | 0 | 20 | 20 of 20 | 0 | 0 | 600 | 885 | 1245 |
| hum-after-speech | adaptive | 0 | 0 | 0 of 20 | 0 | 0 | 600 | 660 | 1245 |
| short-pauses-in-sentence | energy | 0 | 0 | 0 of 20 | 0 | 600 | 600 | 1350 | 1380 |
| short-pauses-in-sentence | adaptive | 0 | 0 | 0 of 20 | 0 | 600 | 600 | 1350 | 1380 |

## Findings

- quiet-room: cut errors 0 (energy) against 0 (adaptive): no difference; WER mean 0 against 0.
- noisy-room: cut errors 20 (energy) against 35 (adaptive): adaptive is worse; WER mean 0 against 0.
- soft-speaker: cut errors 0 (energy) against 0 (adaptive): no difference; WER mean 0.005 against 0.
- hum-after-speech: cut errors 20 (energy) against 0 (adaptive): adaptive is better; WER mean 0 against 0.
- short-pauses-in-sentence: cut errors 0 (energy) against 0 (adaptive): no difference; WER mean 0 against 0.

## Decision

The default stays `energy` (setting `dictation.vad`, session option `vad`). The numbers above are synthetic; the final report applies the rule of the plan with early `auto`, and a real-microphone run is a pending live gate.
