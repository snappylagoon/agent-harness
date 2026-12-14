import { expect, test } from "bun:test";
import type { AutomationRun } from "@agent-harness/client-sdk";
import { canCancel, canRetry, RUNTIME_UNAVAILABLE_MESSAGE, runLabel, RunsEvent, RunsPhase, runsTransition, runtimeUnavailable, type RunsState } from "@agent-harness/app/features/automation/RunsState";

const attempt = { runId: "r", sessionId: "s", attemptId: "a", leaseEpoch: 1, workerId: "w", leaseUntil: 1 };
const runOf = (state: unknown): AutomationRun => ({ id: "r", state } as unknown as AutomationRun);
const terminal = (outcome: string, reason = "x") => ({ phase: "terminal", outcome, reason, finishedAt: 1 });

test.each([
  ["queued", { phase: "queued" }, true, false],
  ["starting", { phase: "starting", attempt }, true, false],
  ["running", { phase: "running", attempt }, true, false],
  ["stopping", { phase: "stopping", attempt, reason: "cancelled" }, false, false],
  ["finalizing", { phase: "finalizing", attempt, outcome: "failed", reason: "x", exitedAt: 1 }, false, false],
  ["terminal", terminal("failed"), false, true],
])("%s run: cancel=%p retry=%p", (_name, state, cancel, retry) => {
  expect(canCancel(runOf(state))).toBe(cancel);
  expect(canRetry(runOf(state))).toBe(retry);
});

test.each([
  [{ phase: "queued" }, "Queued"],
  [terminal("timed_out"), "Timed out"],
  [terminal("rejected", "runtime_unavailable"), "Rejected"],
])("label of %j is %s", (state, label) => expect(runLabel(runOf(state))).toBe(label));

test("only a rejected runtime_unavailable terminal run reads as unavailable", () => {
  expect(runtimeUnavailable(runOf(terminal("rejected", "runtime_unavailable")))).toBe(true);
  expect(runtimeUnavailable(runOf(terminal("rejected", "invalid_request")))).toBe(false);
  expect(runtimeUnavailable(runOf(terminal("failed", "runtime_unavailable")))).toBe(false);
  expect(RUNTIME_UNAVAILABLE_MESSAGE).toBe("Managed execution is unavailable on this host.");
});

test("cancel replies need the current request serial", () => {
  const selected: RunsState = runsTransition({ phase: RunsPhase.List }, { type: RunsEvent.Select, runId: "r" });
  const cancelling = runsTransition(selected, { type: RunsEvent.Cancel, request: 2 });
  expect(cancelling).toEqual({ phase: RunsPhase.Cancelling, runId: "r", request: 2 });
  expect(runsTransition(cancelling, { type: RunsEvent.Cancelled, request: 1 })).toBe(cancelling);
  expect(runsTransition(cancelling, { type: RunsEvent.Failed, request: 1, message: "old" })).toBe(cancelling);
  expect(runsTransition(cancelling, { type: RunsEvent.Cancelled, request: 2 })).toEqual({ phase: RunsPhase.Selected, runId: "r" });
  expect(runsTransition(cancelling, { type: RunsEvent.Failed, request: 2, message: "no" })).toEqual({ phase: RunsPhase.Selected, runId: "r", problem: "no" });
});

test("selection and back are ignored while cancelling; cancel needs a selected run", () => {
  const cancelling: RunsState = { phase: RunsPhase.Cancelling, runId: "r", request: 1 };
  expect(runsTransition(cancelling, { type: RunsEvent.Select, runId: "o" })).toBe(cancelling);
  expect(runsTransition(cancelling, { type: RunsEvent.Back })).toBe(cancelling);
  const list: RunsState = { phase: RunsPhase.List };
  expect(runsTransition(list, { type: RunsEvent.Cancel, request: 1 })).toBe(list);
});
