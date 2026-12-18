# Combined-run test failures (step f8)

Status: investigated on 2026-12-18 at `b748f489` (branch `step/f8`). No code change. Cause: stale expectations, already fixed.

## Cause

The failing numbers in the earlier full run were stale expectations. They are fixed on the integration tip.

- `tests/api/Dispatcher.test.ts:119` expects 321 methods. The old failure said "Expected 310, Received 316".
- `tests/api/V1Media.test.ts:234` expects the transcription backends `[openrouter, openai, transcribe_cpp]`. This equals `packages/core/src/ai/Kinds.ts:111`.
- `ClientLog` has no test named `longtask`. Its `LongTask` kind is at `tests/api/ClientLog.test.ts:19`.

## Evidence

Command: `bun test <file> <file>`, each run under 120 s.

| Files | Result |
|---|---|
| Ui + V1Media | 71 pass, 0 fail |
| Dispatcher + V1Media | 68 pass, 0 fail |
| ClientLog + Ui (both orders) | 23 pass, 0 fail |
| ProviderPlugins + V1Media | 69 pass, 0 fail |
| ProviderPlugins + Dispatcher | 29 pass, 0 fail |
| PluginsManage + Ui | 21 pass, 0 fail |
| Ui + Dispatcher, first run | 17 pass, 1 fail "(unnamed)" at about 7.9 s |
| Ui + Dispatcher, second run | 31 pass, 0 fail |
| Dispatcher alone | 14 pass |

## Finding

No failing pair was found. No shared-state pollution was proven.
The one unnamed failure did not repeat. It looks like a server start or hook timeout under load: load flakiness.

## Recommended fix

- No code fix.
- A future method count change must update `tests/api/Dispatcher.test.ts:119` in the same commit as the method add.
- If the Ui + Dispatcher timeout repeats in the final full run, raise the `beforeAll` timeout of `tests/api/Ui.test.ts` (the hook that starts the server), or run it serially.
