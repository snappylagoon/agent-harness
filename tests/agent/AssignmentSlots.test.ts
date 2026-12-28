import { describe, expect, test } from "bun:test";
import {
  subagentSlotsOf, delegateSlotsOf, defaultRunningSubagents, defaultRunningDelegates,
  setDefaultRunningSubagents, setDefaultRunningDelegates, raiseHostLimits,
} from "@agent-harness/agent/Slots";
import { TurnHooks } from "@agent-harness/agent/hooks/TurnHooks";
import { AiJobState, AssignmentResultStatus, DelegateResultStatus, jobResultText } from "@agent-harness/agent/tools/Jobs";

describe("subagent slot compatibility", () => {
  test("legacy and canonical calls share admission, cancellation and idle cleanup", async () => {
    const pool = subagentSlotsOf("rename-fixture");
    expect(delegateSlotsOf("rename-fixture")).toBe(pool);
    const first = (await pool.acquire(1))!;
    const controller = new AbortController();
    const waiting = delegateSlotsOf("rename-fixture").acquire(1, controller.signal);
    controller.abort();
    expect(await waiting).toBeNull();
    first.release();
    first.release();
    expect([pool.running, pool.waiting]).toEqual([0, 0]);
    expect(subagentSlotsOf("rename-fixture")).not.toBe(pool);
  });

  test.each([undefined, 0, 2.5, 5])("limit setters share state for %p", (limit) => {
    try {
      setDefaultRunningSubagents(limit);
      expect(defaultRunningDelegates()).toBe(defaultRunningSubagents());
      setDefaultRunningDelegates(7);
      expect(defaultRunningSubagents()).toBe(7);
    } finally { setDefaultRunningSubagents(undefined); }
  });

  test("new host limit wins over the legacy spelling", () => {
    try {
      raiseHostLimits({ runningSubagents: 8, runningDelegates: 2 });
      expect(defaultRunningSubagents()).toBe(8);
    } finally { raiseHostLimits(); }
  });
});

test.each(["subagent", "delegate"] as const)("%s hook scope has one canonical child identity", (key) => {
  const child = { name: "child", parentSessionId: "parent", parentTurnId: "turn" };
  const hooks = new TurnHooks({ dispatcher: null, context: { sessionId: "child", tenant: "default", turnId: "turn" }, now: () => new Date(), [key]: child });
  expect(hooks.subagent).toBe(child);
  expect(hooks.delegate).toBe(child);
});

test.each([
  [AiJobState.Succeeded, null, AssignmentResultStatus.Done],
  [AiJobState.Canceled, null, AssignmentResultStatus.Stopped],
  [AiJobState.Lost, null, AssignmentResultStatus.Lost],
  [AiJobState.Failed, "ran out of its steps", AssignmentResultStatus.Budget],
  [AiJobState.Failed, "fixture failed", AssignmentResultStatus.Failed],
] as const)("result status for %s / %s remains %s", (state, error, status) => {
  expect(DelegateResultStatus).toBe(AssignmentResultStatus);
  const text = jobResultText({ id: "job-1", tool: "child", childSessionId: "child-1", state, error, output: "done" });
  expect(text).toContain(`status="${status}"`);
});
