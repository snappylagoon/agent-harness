Status: Implemented in `harness-steering` with scripted coverage (native, Codex, ACP, durable delivery, explicit duplicate-risk resend/dismiss and gated Claude/Pi one-shot fallback); baseline `32de2d4b5` already implemented native, Codex and ACP steering. How it works is in `docs/HARNESSES.md`; live steering verification for real Codex, Grok and Antigravity and Claude/Pi streaming remains pending.

# Steering across all harnesses

## 1. Problem summary

- **Goal** Keep a user's correction in the active Agha turn wherever supported, preserve explicit Queue, and make delivery failures visible without silently resending input.
- **Scope** Cover the built-in loop and all registered adapters. Include Pi from `packages/harnesses/src/index.ts:54–58` alongside the four desktop IDs in `packages/core/src/Harnesses.ts:1–9`. Preserve existing authentication, MCP, permissions, model selection, replay limits, resume and cancellation.
- **Proposed policy** Preserve each protocol's safe delivery boundary. For Claude Code, use Orca's immediate priority for human corrections and T3's conservative acknowledgement rules. Preserve Agha's non-interrupting updates.
- **Outside scope** Switching all harnesses to an SDK, keeping processes across turns, changing prompts, merging or releasing the branch.

### Claude Code reference implementations

| Reference under `references/` | Evidence | Decision |
|---|---|---|
| `orca/src/main/claude/structured/dispatch/claude-structured-dispatch.ts:191–230` | UUID, active turn recheck, priority chosen at write time | Recheck after any asynchronous wait |
| `orca/src/main/claude/structured/journal/claude-result-journaling.ts:106–118` | Interrupted step can have a successor | Separate step and turn completion |
| `t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:11071–11104,16586` | Recognized echo or started UUID, discarded input, next priority | Distinguish receipt, consumption and discard |

| Open protocol question | Required evidence before enablement |
|---|---|
| Does Codex confirm acceptance before turn completion? | Trace request ID, returned turn ID, completion and disconnect in both orders. Check whether background input interrupts. |
| Can each ACP dialect identify the active prompt and cancellation cause? | Capture separate Antigravity and Grok traces with late updates, external cancellation and immediate completion. |
| Does Pi support correlated live input in a compatible mode? | Probe RPC steering, follow-up, abort and session continuity with the existing extension and tool policy. Keep JSON fallback until proven. |
| Which Claude CLI versions and launch modes expose equivalent input and acknowledgements? | Record sanitized CLI fixtures for fresh, resumed and nonpersistent sessions. Check stream input, replay flags, UUID preservation, priority and lifecycle semantics. |
| Can a final result be distinguished from an interrupted or preceding result while stdin remains open? | Capture both event orders, normal completion without a steer, foreground commands and compaction boundaries. Disable ambiguous modes. |
| Can this CLI safely handle a correction during an outstanding permission or tool request? | Prove request and answer correlation. Defer input to a safe boundary where unsupported. Never synthesize permission answers. |

## 2. Current flow graph

```text
ChatScreen.tsx:272 → client.turns.steer → SessionQueue.ts:275–302
QueuePanel.tsx:127 → queue.steer → SessionQueueEdit.ts:73–90
  → Coding.ts:191–200 takesSteers excludes Claude Code and Pi
    → direct send falls back to next turn or refuses
    → promotion refused, original queued item remains
  → supported running turn → queued request + action → after-commit wake
    → JournalHeartbeat.ts:116–146 claims request → commit → onSteer
    ├─ Agha → Graph takes inject or redirect → appendSteer → journal
    └─ AiSteering.observe → adapter → acknowledge (head only)
       ├─ Codex → turn/steer → matching turn ID
       └─ Antigravity / Grok → cancel or wait → same-session prompt → update or stop
    → Drive.ts:585–595,666,729 → appendSteer → SessionJournal.ts:530–540 applies request
    → pending at close → Transcript.ts:146–150 rejects
      → QueueDrain.ts:62–80 expires, drops refuse-only or runs next turn

ClaudeCode.ts:111–124,217–246 → text prompt + streaming JSON output
  → cli/Harness.ts:358–399,431 → cli/Process.ts:136–139 ends stdin
  → ClaudeCode.ts:392–416 parses result → normaliser → exit
```

- **Failure risk** A write can succeed before the journal records acceptance. A remaining queued request can run again after exit or host recovery.
- **Ordering risk** `AiSteering.acknowledge` ignores a later request while an earlier one is pending. A deferred background update can delay a human correction.

## 3. Expected behaviour & flow graph

```text
Queue ───────────────────────────────────────────────────────────→ next turn [R1]
Steer or promote → session admission → claim → resolved harness [R1]
  ├─ Agha → graph boundary → append and apply [R8]
  ├─ Codex → active thread and turn RPC [R9]
  ├─ Antigravity / Grok → stop or wait → same-session continuation [R10,R11]
  ├─ Claude Code → streaming child [R2,R3]
  └─ Pi → verified live mode or JSON fallback [R12]

External dispatch [R4,R6,R7]
  ├─ unsupported / definitively unwritten → existing queue or refusal [R6]
  └─ choose delivery mode → persist attempt → dispatch
       ├─ received → wait for consumption evidence [R4]
       ├─ matched acceptance → acknowledge → ordered transcript → applied [R4]
       ├─ confirmed discard before use → clear attempt → fallback [R6]
       └─ ambiguous exit → hold for explicit user resolution [R6]
Interrupted step with proven successor → continue same turn [R5]
Terminal result / Stop / deadline → stop writes → settle → reap [R5,R7]
```

| ID | Trigger | Observable outcome |
|---|---|---|
| R1 | Direct Steer or promotion on a capable running turn | Same Agha turn and request identity. Explicit Queue, idle, suspended redirects and refusal retain existing semantics. |
| R2 | Start a capable Claude turn | One initial prompt, one child, one final outcome even without any corrections. No history replay on a correction. |
| R3 | Human interrupt, non-interrupting update or compaction | Use `now` for interrupting input, `next` for background and verified compaction support. Otherwise defer safely. Never restart compaction merely to steer. |
| R4 | Adapter proves acceptance for this attempt | One applied request and one transcript entry after prior tool results and before successor output. Receipt or successful write alone leaves delivery pending. |
| R5 | Result arrives around a correction | Only a correlated superseded step continues. Preserve actual errors, usage, tool closure and a single terminal event. |
| R6 | Rejection, ambiguous delivery or restart | Only confirmed unused input can fall back automatically. Uncertain input remains visible with explicit resend or dismiss. |
| R7 | Stop, timeout, cancellation, stale message or disconnect | No late write, duplicate application, lost confirmed correction, leaked observer or orphan child. |
| R8 | Agha inject or redirect | Inject waits for tool results. Redirect closes outstanding calls before changing direction. No external reservation. |
| R9 | Codex direct or promoted steer | Send only to the active thread and expected turn. Require matching RPC success. Defer background input if non-interruption is unproven. |
| R10 | Antigravity correction | Request cancellation once, await a correlated stop or normal completion, then continue in the same session. Background input waits. |
| R11 | Grok correction | Apply R10 with Grok-specific evidence. No overlap, cross-prompt acknowledgements or restart after independent cancellation in either dialect. |
| R12 | Pi or unsupported mode | Use correlated steering only in verified modes. Otherwise queue or refuse visibly. Failed promotion preserves the original item. |

- **External commands** Map inject and redirect to the adapter's continuation path. Preserve the command in the journal. Only interrupt when requested and supported.
- **Capability loss** Recheck the resolved mode before sending. Route unwritten input through R6. Never silently change an explicit Queue into live input.

### Transition rules for external delivery

| Delivery state | Event and guard | Next state and effect |
|---|---|---|
| Pending | Turn still active, capability and content supported | Reserve attempt with request ID, turn ID and fresh attempt ID before external dispatch |
| Reserved | Write begins | Await evidence. Track receipt only if supplied. |
| Reserved or awaiting | Proven zero bytes or explicit discard before consumption | Release reservation, remove from live dispatch, preserve queue policy |
| Awaiting | Protocol-specific acceptance evidence for the active attempt | Accepted. Drain through existing ordered transcript path. |
| Accepted | Journal commits application | Applied. Ignore duplicate acknowledgements and later discard. |
| Reserved or awaiting | Crash, ambiguous write, deadline or terminal exit without proof | Uncertain. Exclude from automatic dispatch and drain. |
| Uncertain | User dismisses or explicitly resends | Resolve original once. Resend creates one new idempotent request with duplicate warning. |
| Any | Wrong process, session, turn, attempt ID or stale callback | No transition |

- **Ordering** Serialize writes and initially allow one unresolved send per turn. Preserve FIFO. Bound waits and show delayed delivery. Test a background update followed by a human correction. Do not silently drop or bypass the head.
- **Turn lifecycle** Starting → running → awaiting continuation only on matching interruption → running on successor → closing → closed. Stop or fatal failure from any active phase enters closing. Bound continuation waits by the existing deadline and a tested protocol timeout.
- **Recovery** Reconcile committed application evidence first. Treat an unresolved durable reservation conservatively after owner loss, including a crash before write. Never replay solely because a timer fired.

## 4. Key changes

| Owner under `packages/` unless marked | Rules and responsibility | Proof |
|---|---|---|
| `agent/src/engine/Graph.ts:353–364,647–664` | R8. Keep native command handling local. | `EngineSteering.test.ts` with open tools |
| `harnesses/src/codex/AppServerHarness.ts:295–315` | R9. Distinguish RPC rejection from transport loss. Join outstanding delivery before settlement. | `CodexAppServer.test.ts` with delayed replies |
| `harnesses/src/acp/AcpHarness.ts:257–286,305–320` | R10–R11. Track prompt identity, cancellation owner and continuation acceptance per dialect. | `AcpClient.test.ts` and separate dialect fixtures |
| `harnesses/src/bindings/Pi.ts:87–99,182` | R12. Check live transport compatibility with JSON mode and session settings. | `CodexReader.test.ts` and scripted Pi process |
| `harnesses/src/bindings/ClaudeCode.ts` | R2–R5. Own version capabilities, frame encoding, lifecycle parsing and result classification per invocation. | Sanitized raw line fixtures and argv assertions |
| `agent/src/harness/cli/Process.ts`, `Harness.ts` | R2, R7. Opt-in writable stdin, ordered writes, backpressure, write errors, end-once and shutdown. | Scripted child exits normally while waiting for EOF |
| `agent/src/engine/Steering.ts`, `Transcript.ts`, `agent/src/harness/Drive.ts` | R4–R7. Distinguish accepted, unused and uncertain input. Keep transcript ownership and settlement centralized. | Tool ordering, two corrections and terminal race tests |
| `sessions/src/Coding.ts`, `services/SessionQueue.ts`, `SessionQueueEdit.ts` | R1, R8–R12. Share capability checks across direct and promoted requests. | Direct, promote, refuse and unsupported matrix |
| `sessions/src/records/Request.ts`, `JournalHeartbeat.ts`, `SessionJournal.ts`, `services/QueueDrain.ts` | R4, R6. Persist attempt identity and disposition, reconcile recovery and enforce drain eligibility. | Commit, rollback, crash and reconnect tests |
| App `ChatScreen.tsx`, `QueuePanel.tsx` and existing queue client | R1, R6. Show pending, queued and uncertain outcomes through existing request projections. | Reconnect preserves warning and available actions |

## 5. Implementation steps

### A. Establish capability and protocol contracts (R1–R12)

- [ ] Inventory the registered harnesses and resolved modes against `Coding.ts:191–200`. Use one typed capability decision for direct input, promotion and UI availability. Test unknown IDs, unavailable versions and a resolved harness differing from the requested one.
- [ ] Reproduce the baseline from both composer and queue panel. Record admission, dispatch, acknowledgement, transcript and final queue state per adapter. Use synthetic markers and omit credentials.
- [ ] Verify Agha's graph boundaries first. Table-test inject, redirect, non-interrupting updates, suspension and Stop with open and completed tools. Preserve native ordering without an external transport.
- [ ] Resolve the protocol questions above independently. Keep unverified modes on queue or refusal even when another version or dialect passes.

#### Claude Code compatibility

- [ ] Extend the Claude fixtures used by `tests/harnesses/CodexReader.test.ts`. Compare CLI stream input and replay behavior with Orca and T3. Record version and event order with synthetic content.
- [ ] Exercise normal reply, correction during text and tool execution, compaction, delayed background input, discard, Stop and an actual error. Identify which echoes prove consumption.
- [ ] Define a tested capability table independent of the broad recorded version prefix. For unsupported combinations retain one-shot operation. If the CLI cannot provide reliable correlation, keep admission disabled and document the SDK decision separately.

### B. Prove ordinary Claude turns with streaming stdin (R2, R7)

- [ ] Add an optional input contract to the existing CLI binding. Keep Claude wire fields inside its package. Keep the existing string stdin path for other callers.
- [ ] Encode the resolved initial prompt once. Use validated session identity and existing permission, environment, tool, attachment and persistence rules.
- [ ] Add a scripted child that reads newline-delimited frames, emits split output and waits for EOF. Close stdin on verified terminal output before waiting for process exit. Exercise backpressure, broken pipes, cancellation and hung shutdown on Windows and POSIX.

### C. Prevent duplicate delivery before enabling live writes (R4, R6, R7)

- [ ] Model delivery with a discriminated union and exhaustive transitions. Reuse typed request options for durable attempt metadata if round-trip and query tests allow. Keep request state transitions in `requestStep`.
- [ ] Expose an awaited reservation through existing harness services and the owning journal. Commit before dispatch. Revalidate ownership before writing. Never nest units or hold a database lease across child I/O.
- [ ] Guard heartbeat selection, queue drain, promotion, edit, withdrawal and recovery against unresolved attempts. Keep unattempted and confirmed unused requests on the existing expiry and refusal paths.
- [ ] Project uncertain delivery through the existing API and transactional event bus. Reuse UI invalidation and queue actions with explicit resolution. Verify double-click, rollback, reconnect and restart before and after acceptance.

### D. Integrate each external adapter after C (R3–R7, R9–R12)

#### Codex (R9)

- [ ] Extend `CodexAppServerStub.ts` to delay, reject, duplicate or lose replies. Reproduce completion before acknowledgement and a stale reply after thread reuse.
- [ ] Keep serialized sends. Freeze admission on terminal events, settle the in-flight RPC within the deadline, then flush accepted input before closing. A mismatch or disconnect after dispatch is uncertain. Leave unsent followers eligible for fallback.
- [ ] Verify two quick corrections preserve order. Check that Stop during prompt conversion prevents transmission and that a rejected first request cannot be overtaken.

#### Antigravity and Grok (R10, R11)

- [ ] Model ready → prompting → cancelling for steer → continuing → prompting. Stop, timeout, lost session or unrelated cancellation enters closing. Recheck Stop after prompt conversion and before continuation.
- [ ] Replace blanket batch acknowledgement with one attributable attempt per continuation. Verify the prompt boundary before accepting updates. If attribution is impossible, hold ambiguous input under R6.
- [ ] For Antigravity, test streaming text, tool permission pending, duplicate cancel, delayed prior updates and normal completion racing cancellation. Assert one session ID and no overlapping prompts.
- [ ] Repeat independently for Grok with its own protocol trace. Include background-only input, background followed by a correction, unsolicited cancellation and failure on the second prompt.

#### Pi (R12)

- [ ] Compare the existing JSON invocation with a scripted RPC session. Check initial prompt, steer, non-interrupting follow-up, abort, tool access and resume.
- [ ] If correlation and parity hold, bind the verified transport through existing harness services and run the external delivery matrix. Otherwise prove one-shot fallback, refusal and preserved promotion state.

#### Claude Code (R2–R7)

- [ ] Subscribe once per invocation after the initial frame. Consume already pending input. Recheck turn, abort signal, compaction and priority after waits. Reuse prompt conversion for the correction only. Decline unsupported content before writing.
- [ ] Match provider UUIDs to active attempts. Separate initial echoes, tool results and unrelated user records. Release confirmed discards without blocking subsequent requests. Ignore duplicates.
- [ ] Classify interruption before normalisation. Handle result-before-ack and ack-before-result with bounded buffering. Never suppress errors solely because a steer is pending. Verify usage across intermediate results.
- [ ] Flush accepted input at safe tool boundaries and on exit. Exclude uncertain attempts from generic rejection. Detach observers, cancel pending writes and reap the child on all exit paths.

### E. Enable, verify and roll back (R1–R12)

- [ ] Enable each verified mode independently. Resolve capability before admitting direct or promoted requests. Recheck at runtime and preserve queue policy on capability loss.
- [ ] During development run only changed test files, including relevant cases in `tests/agent/EngineSteering.test.ts` and `tests/sessions/QueueEdit.test.ts`. Use table-driven cases for the transition rows.
- [ ] Run `bun run golden --tier=fast` for integration. Include Agha, Codex, Antigravity, Grok, Claude Code and Pi. Record failures separately from unavailable live checks.
- [ ] For each desktop harness in isolation and Pi through its registered entrypoint, steer a long harmless task to return a unique marker. Verify one turn, one correction, one final answer and no follow-up after reload. Repeat with promotion, explicit Queue, background delivery, Stop and simulated acknowledgement loss.
- [ ] Update `docs/AGENT_SESSIONS.md` and this status with supported versions, limits and verification evidence. Keep unverified modes disabled.
- [ ] Record harness, version, mode, test evidence and live result separately. For fallback modes verify one queued item starts once, refuse-only starts none and promotion leaves the original intact.
- [ ] Roll back one adapter at a time. Disable its live admission, settle existing attempts, retain recovery and resolution for outstanding records, then verify queue or refusal and unaffected steering elsewhere.

### Limits

- [ ] Live verification requires each harness's compatible runtime and authentication. Scripted fixtures alone cannot establish priority or acknowledgement semantics.
- [ ] Confirm the branch baseline against current dev before integration. Keep unrelated worktrees and the running desktop untouched during implementation.
