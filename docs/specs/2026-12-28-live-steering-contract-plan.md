Status: Built except Pi (2026-12-28): `agent/src/harness/Steer.ts` and `HARNESS_STEER_MODES`; see HARNESSES.md, "Steering". Not built: Pi's port, the "Interrupt and send" label, removal of Claude Code's unused evidence gate. Claude Code has no time limit on purpose: it reports `started` only after the running tool or answer. The issues below describe the code before.

# One shape for live steering across harnesses

## Today

| Harness | How a steer is sent | What proves it was taken | A steer that fails | Interrupts the run |
|---|---|---|---|---|
| Built-in | Read by the loop before the next model call | The loop itself | n/a | No |
| Codex (`codex/AppServerHarness.ts`) | `turn/steer` with `expectedTurnId` | Reply naming the same turn | Released on a rejection that proves it unused, else uncertain | No |
| Claude Code (`claude/LiveSteer.ts`) | A stream-json frame on open stdin | `command_lifecycle: started` for its uuid | Released | No |
| Grok, Antigravity (`acp/AcpHarness.ts`) | Cancels the prompt, then sends the steer as a new prompt | The new prompt ends normally | Uncertain | Yes |
| Pi (`bindings/Pi.ts`) | Not sent: queued for the next turn | n/a | n/a | n/a |

Already shared: the durable attempt (`sessions/src/SteerDelivery.ts`: reserve, begin write, accept, release, uncertain), FIFO order, `nativeSteer` (text and images) and `AiSteering.acknowledge`, after which the driver writes the message into the transcript.

## Issues

1. Each harness writes the sequence reserve, begin write, send, settle, acknowledge itself, with its own checks for cancel, deadline and a closed turn (about 120 lines in Codex, 50 in Claude).
2. The copies differ. Claude Code has no time limit on waiting for `started` and does not check cancellation between reserve and write. It releases when the process ends after the frame was written and never started, although "written" is not proof of "unused"; a queued frame still runs after stdin closes, so this has not been seen, but it is not guaranteed.
3. `STEER_DELIVERY` (`sessions/src/Coding.ts`) is a hand-kept table away from the adapters, so a harness can be listed `live` without being able to do it.
4. Claude Code's old gate (`CLAUDE_STREAM_INPUT_EVIDENCE`, `ClaudeStreamInputTrust`) is now unused code.
5. Steering while an approval is pending is untested for every CLI harness.

## Common shape

One coordinator owns the sequence. An adapter only says how to send and how to read the answer.

```ts
type SteerSent =
  | { kind: "accepted"; receipt: string }
  | { kind: "unused" }                                        // proven not consumed: release
  | { kind: "uncertain"; cause: AiSteerDeliveryUncertainty };  // never resend by itself

interface SteerPort {
  /** False when the run cannot take input now (no turn id, stdin closed). */
  ready(): boolean;
  /** Send one steer and wait for the harness's proof, until `signal` aborts. */
  send(input: { text: string; images: Image[] }, signal: AbortSignal): Promise<SteerSent>;
}
```

`coordinateSteers(step, context, port, limits)` does the rest: FIFO; only `interrupt` steers; input size limit; reserve, re-check, begin write; abort on cancel, deadline or process exit; map the result; acknowledge; release or mark uncertain; on close, wait for the one in flight.

| State | Event | Next |
|---|---|---|
| queued | run ready | reserved |
| reserved | cancelled or closed | queued (released) |
| reserved | begin write | awaiting |
| awaiting | accepted | applied (acknowledged once) |
| awaiting | unused | queued (released) |
| awaiting | uncertain, deadline, exit, cancel | held for the person, never resent automatically |

A refused or unused steer keeps everything behind it queued.

Each harness declares how it takes a steer, next to its adapter, and `steerCapability` reads that:

- `inject`: into the running work (built-in, Codex, Claude Code, Pi).
- `restart`: cancel and prompt again (ACP). It drops work in progress, so the UI should say "Interrupt and send".
- `next_turn`: cannot.

## Per harness

| Harness | Port | Notes |
|---|---|---|
| Codex | `turn/steer`; rejection codes map to `unused` | Move as is |
| Claude Code | frame write; `started` is `accepted` | A write that failed is `unused`; written and not started is `uncertain` |
| Pi | `--mode rpc`, `{"type":"steer"}` | Needs a move from `--mode json`. Find which event proves delivery (`queue_update` is a candidate) before claiming `inject` |
| Grok, Antigravity | cancel, then `session/prompt` | Keep `restart`. Its continuation loop stays in the adapter; only the attempt handling moves. Check whether either CLI has a real steer method |

## Steps

1. A conformance test that any port must pass, run against a fake port: order, cancel at each point, deadline, exit, refusal, one acknowledge.
2. Extract the coordinator and move Codex onto it, with its tests unchanged.
3. Move Claude Code (fixes issue 2), and remove the unused gate.
4. Declare the mode on each adapter and derive `steerCapability` from it.
5. Move ACP's attempt handling.
6. Pi: record its RPC events first, then add its port.

Each step is proven on the real CLI where a login exists (Codex and Claude Code today). Grok and Antigravity are not installed here.
