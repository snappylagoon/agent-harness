# Agent session reads and background delivery

Status: Measured before and after the removal on Windows with Bun 1.4.5 and in-memory storage.

One sample per input against the same running child, with the default polling interval. The timer covered tool invocation and result rendering. Storage units were counted at open.

| Version | Input | Elapsed | Units opened | Result |
|---|---|---:|---:|---|
| Before | `detail: status` | 31 ms | 1 | Working |
| Before | `detail: status, wait: 2` | 2,027 ms | 3 | Working |
| After | `detail: status` | 54 ms | 1 | Working |
| After | `detail: status, wait: 2` | 3 ms | 0 | `invalid_input` |

The timed call kept the lead turn open and read the same state three times. The recorded [agent session live run](2026-12-17-agent-session.md) also observed that a completed child's result was already present when the lead was asked what the child had reported. Keep the one-shot read for explicit progress checks and describe how the lead receives a reply after it ends its turn. This test measures one tool call and its storage reads. It does not measure model token use or live model routing.
