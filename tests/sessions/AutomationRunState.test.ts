import { describe, expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";
import { nextAutomationRun, type AutomationAttempt, type AutomationRun, type AutomationRunEvent, type AutomationRunState } from "@agent-harness/sessions";

const NOW = 10_000;
const DEADLINE = 100_000;
const LEASE_UNTIL = 20_000;
const attempt: AutomationAttempt = { runId: "r1", sessionId: "s1", attemptId: "a1", leaseEpoch: 1, workerId: "w1", leaseUntil: LEASE_UNTIL };
const fence = { identity: { runId: "r1", sessionId: "s1", attemptId: "a1", leaseEpoch: 1 }, workerId: "w1" };
const exited = { kind: "ended", outcome: "succeeded", cleanup: "exited", ...fence } as const;
const report = { assertions: [{ title: "ok", outcome: "passed", durationMs: 1 }] } as const;

function run(state: AutomationRunState, over: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: "r1", tenant: "t", sessionId: "s1", callerId: "c", caller: {} as never, requestId: "q", requestHash: "h",
    snapshot: { deadlineAt: DEADLINE, policy: { limits: { assertionCount: 2 } } } as never,
    state, revision: 3, attemptSerial: state.phase === "queued" ? 0 : 1, retryOf: null, createdAt: 1, updatedAt: 2, ...over,
  };
}
const queued: AutomationRunState = { phase: "queued" };
const starting: AutomationRunState = { phase: "starting", attempt };
const running: AutomationRunState = { phase: "running", attempt };
const stopping = (reason: "cancelled" | "timed_out" | "grant_revoked" | "executor_lost"): AutomationRunState => ({ phase: "stopping", attempt, reason });
const finalizing = (over: Record<string, unknown> = {}): AutomationRunState => ({ phase: "finalizing", attempt, outcome: "succeeded", reason: "executor_result", exitedAt: 5, report: null, ...over } as never);
const terminal: AutomationRunState = { phase: "terminal", outcome: "succeeded", reason: "executor_result", finishedAt: 5, report: null };

type Row = [name: string, from: AutomationRunState, event: AutomationRunEvent, expected: Partial<AutomationRunState> & { phase: string }, now?: number];

const transitions: Row[] = [
  ["queued+claim -> starting with lease", queued, { kind: "claim", workerId: "w1", attemptId: "a1", leaseMs: 10_000 }, { phase: "starting", attempt: { ...attempt, leaseUntil: NOW + 10_000 } } as never],
  ["queued+claim past deadline -> timed_out", queued, { kind: "claim", workerId: "w1", attemptId: "a1", leaseMs: 1000 }, { phase: "terminal", outcome: "timed_out", reason: "deadline" } as never, DEADLINE],
  ["queued+stop cancelled -> cancelled", queued, { kind: "stop", reason: "cancelled" }, { phase: "terminal", outcome: "cancelled", reason: "cancelled" } as never],
  ["queued+stop timed_out -> timed_out", queued, { kind: "stop", reason: "timed_out" }, { phase: "terminal", outcome: "timed_out", reason: "timed_out" } as never],
  ["queued+denied -> rejected", queued, { kind: "denied", reason: "no_grant" }, { phase: "terminal", outcome: "rejected", reason: "no_grant" } as never],
  ["starting+started -> running", starting, { kind: "started", ...fence }, { phase: "running", attempt } as never],
  ["starting+refused -> rejected", starting, { kind: "refused", reason: "runtime_unavailable", ...fence } as never, { phase: "terminal", outcome: "rejected", reason: "runtime_unavailable" } as never],
  ["stopping(cancelled)+refused -> cancelled", stopping("cancelled"), { kind: "refused", reason: "runtime_unavailable", ...fence } as never, { phase: "terminal", outcome: "cancelled", reason: "cancelled" } as never],
  ["stopping(timed_out)+refused -> timed_out", stopping("timed_out"), { kind: "refused", reason: "runtime_unavailable", ...fence } as never, { phase: "terminal", outcome: "timed_out", reason: "timed_out" } as never],
  ["starting+stop -> stopping", starting, { kind: "stop", reason: "cancelled" }, { phase: "stopping", reason: "cancelled" } as never],
  ["running+stop -> stopping", running, { kind: "stop", reason: "grant_revoked" }, { phase: "stopping", reason: "grant_revoked" } as never],
  ["running+ended(exited) -> finalizing with result", running, exited, { phase: "finalizing", outcome: "succeeded", reason: "executor_result" } as never],
  ["running+ended past deadline -> timed_out", running, exited, { phase: "finalizing", outcome: "timed_out", reason: "deadline" } as never, DEADLINE],
  ["running+ended(unconfirmed) -> stopping executor_lost", running, { ...exited, cleanup: "unconfirmed" }, { phase: "stopping", reason: "executor_lost" } as never],
  ["starting+ended(unconfirmed) -> stopping executor_lost", starting, { ...exited, cleanup: "unconfirmed" }, { phase: "stopping", reason: "executor_lost" } as never],
  ["stopping+ended(exited) keeps stop reason", stopping("cancelled"), exited, { phase: "finalizing", outcome: "cancelled", reason: "cancelled" } as never],
  ["stopping+exit_confirmed keeps stop reason", stopping("grant_revoked"), { kind: "exit_confirmed", ...fence }, { phase: "finalizing", outcome: "cancelled", reason: "grant_revoked" } as never],
  ["stopping(executor_lost)+exit_confirmed -> lost", stopping("executor_lost"), { kind: "exit_confirmed", ...fence }, { phase: "finalizing", outcome: "lost", reason: "executor_lost" } as never],
  ["finalizing+evidence valid -> report stored", finalizing(), { kind: "evidence", assertions: report.assertions, ...fence }, { phase: "finalizing", report } as never],
  ["finalizing+finalized -> terminal keeps outcome", finalizing({ report }), { kind: "finalized", ...fence }, { phase: "terminal", outcome: "succeeded", reason: "executor_result", report } as never],
  ["finalized with artifact error downgrades succeeded", finalizing(), { kind: "finalized", error: "artifact_invalid", ...fence }, { phase: "terminal", outcome: "failed", reason: "artifact_invalid" } as never],
  ["finalized with artifact error keeps cancelled", finalizing({ outcome: "cancelled", reason: "cancelled" }), { kind: "finalized", error: "artifact_storage_failed", ...fence }, { phase: "terminal", outcome: "cancelled", reason: "artifact_storage_failed" } as never],
  ["heartbeat before expiry extends lease", running, { kind: "heartbeat", leaseMs: 60_000, ...fence }, { phase: "running", attempt: { ...attempt, leaseUntil: NOW + 60_000 } } as never],
  ["heartbeat extends lease while stopping", stopping("cancelled"), { kind: "heartbeat", leaseMs: 1, ...fence }, { phase: "stopping", attempt: { ...attempt, leaseUntil: NOW + 1 } } as never],
  ["lease_expired at expiry -> stopping executor_lost", running, { kind: "lease_expired" }, { phase: "stopping", reason: "executor_lost" } as never, LEASE_UNTIL],
];

describe("nextAutomationRun transitions", () => {
  test.each(transitions)("%s", (_name, from, event, expected, now = NOW) => {
    const before = run(from);
    const after = nextAutomationRun(before, event, now);
    expect(after).not.toBe(before);
    expect(after.state).toMatchObject(expected as never);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.updatedAt).toBe(now);
  });

  test("claim increments attemptSerial as leaseEpoch", () => {
    const after = nextAutomationRun(run(queued, { attemptSerial: 4 }), { kind: "claim", workerId: "w", attemptId: "a", leaseMs: 5 }, NOW);
    expect(after.attemptSerial).toBe(5);
    expect((after.state as { attempt: AutomationAttempt }).attempt.leaseEpoch).toBe(5);
  });

  test("stopping+ended(unconfirmed) stays stopping and never finalizes", () => {
    const before = run(stopping("cancelled"));
    expect(nextAutomationRun(before, { ...exited, cleanup: "unconfirmed" }, NOW)).toBe(before);
  });
});

const inert: Row[] = [
  ["claim leaseMs 0", queued, { kind: "claim", workerId: "w", attemptId: "a", leaseMs: 0 }, { phase: "queued" }],
  ["claim leaseMs over 60000", queued, { kind: "claim", workerId: "w", attemptId: "a", leaseMs: 60_001 }, { phase: "queued" }],
  ["claim leaseMs fractional", queued, { kind: "claim", workerId: "w", attemptId: "a", leaseMs: 1.5 }, { phase: "queued" }],
  ["claim empty worker", queued, { kind: "claim", workerId: "", attemptId: "a", leaseMs: 5 }, { phase: "queued" }],
  ["claim on running", running, { kind: "claim", workerId: "w", attemptId: "a", leaseMs: 5 }, { phase: "running" }],
  ["heartbeat after expiry", running, { kind: "heartbeat", leaseMs: 5, ...fence }, { phase: "running" }, LEASE_UNTIL],
  ["heartbeat leaseMs 0", running, { kind: "heartbeat", leaseMs: 0, ...fence }, { phase: "running" }],
  ["heartbeat leaseMs over 60000", running, { kind: "heartbeat", leaseMs: 60_001, ...fence }, { phase: "running" }],
  ["lease_expired before expiry", running, { kind: "lease_expired" }, { phase: "running" }],
  ["lease_expired while stopping", stopping("cancelled"), { kind: "lease_expired" }, { phase: "stopping" }],
  ["evidence over assertionCount", finalizing(), { kind: "evidence", assertions: [report.assertions[0]!, report.assertions[0]!, report.assertions[0]!], ...fence }, { phase: "finalizing" }],
  ["evidence malformed outcome", finalizing(), { kind: "evidence", assertions: [{ title: "x", outcome: "skipped", durationMs: 1 }] as never, ...fence }, { phase: "finalizing" }],
  ["evidence negative duration", finalizing(), { kind: "evidence", assertions: [{ title: "x", outcome: "passed", durationMs: -1 }], ...fence }, { phase: "finalizing" }],
  ["evidence title too long", finalizing(), { kind: "evidence", assertions: [{ title: "x".repeat(2001), outcome: "passed", durationMs: 1 }], ...fence }, { phase: "finalizing" }],
  ["second evidence after report", finalizing({ report }), { kind: "evidence", assertions: [], ...fence }, { phase: "finalizing" }],
  ["started on running", running, { kind: "started", ...fence }, { phase: "running" }],
  ["stop on stopping (first stop wins)", stopping("cancelled"), { kind: "stop", reason: "timed_out" }, { phase: "stopping" }],
  ["stop on finalizing", finalizing(), { kind: "stop", reason: "cancelled" }, { phase: "finalizing" }],
  ["denied on running", running, { kind: "denied", reason: "x" }, { phase: "running" }],
  ["exit_confirmed on running", running, { kind: "exit_confirmed", ...fence }, { phase: "running" }],
  ["finalized on running", running, { kind: "finalized", ...fence }, { phase: "running" }],
];

describe("inert events return the same run", () => {
  test.each(inert)("%s", (_name, from, event, _e, now = NOW) => {
    const before = run(from);
    expect(nextAutomationRun(before, event, now)).toBe(before);
  });
});

const fenceVariants: [string, (f: typeof fence) => typeof fence][] = [
  ["wrong leaseEpoch", f => ({ ...f, identity: { ...f.identity, leaseEpoch: 2 } })],
  ["wrong attemptId", f => ({ ...f, identity: { ...f.identity, attemptId: "a0" } })],
  ["wrong runId", f => ({ ...f, identity: { ...f.identity, runId: "r2" } })],
  ["wrong sessionId", f => ({ ...f, identity: { ...f.identity, sessionId: "s2" } })],
  ["wrong workerId", f => ({ ...f, workerId: "w2" })],
];
const fencedKinds = (f: typeof fence): AutomationRunEvent[] => [
  { kind: "started", ...f }, { kind: "refused", reason: "runtime_unavailable", ...f } as never, { kind: "heartbeat", leaseMs: 5, ...f },
  { ...exited, ...f }, { kind: "exit_confirmed", ...f }, { kind: "evidence", assertions: [], ...f }, { kind: "finalized", ...f },
];

describe("fencing", () => {
  for (const [name, mutate] of fenceVariants) {
    test(`${name} is inert in every attempt phase`, () => {
      for (const state of [starting, running, stopping("cancelled"), finalizing()]) {
        const before = run(state);
        for (const event of fencedKinds(mutate(fence))) expect(nextAutomationRun(before, event, NOW)).toBe(before);
      }
    });
  }
  test("fenced event on a queued run (no attempt) is inert", () => {
    const before = run(queued);
    for (const event of fencedKinds(fence)) expect(nextAutomationRun(before, event, NOW)).toBe(before);
  });
});

describe("terminal is immutable", () => {
  const events: AutomationRunEvent[] = [
    { kind: "denied", reason: "x" }, { kind: "claim", workerId: "w1", attemptId: "a1", leaseMs: 5 }, { kind: "stop", reason: "cancelled" },
    { kind: "lease_expired" }, ...fencedKinds(fence),
  ];
  test.each(events.map(e => [e.kind, e] as const))("%s returns the identical object", (_kind, event) => {
    const before = run(terminal);
    expect(nextAutomationRun(before, event, NOW)).toBe(before);
  });
});

describe("automation event types", () => {
  test.each([
    ["AutomationScriptChanged", "automation.script_changed"], ["AutomationRunChanged", "automation.run_changed"],
    ["AutomationGrantChanged", "automation.grant_changed"], ["AutomationArtifactChanged", "automation.artifact_changed"],
  ] as const)("%s", (key, value) => { expect(EventType[key]).toBe(value); });
});
