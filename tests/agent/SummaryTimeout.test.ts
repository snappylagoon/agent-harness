import { describe, expect, test } from "bun:test";

import { TurnSummary } from "@agent-harness/agent/default/nodes/Operations";
import { DEFAULT_ATTEMPT_TIMEOUT_MS, SUMMARY_ATTEMPT_TIMEOUT_MS } from "@agent-harness/agent/operations/RunOperation";
import { operationContextOf } from "@agent-harness/agent/operations/Wire";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationTrigger } from "@agent-harness/core/operations/Run";
import { ScriptedGenerator, agentContext, answer, recordingStep, user } from "./EngineSupport";

describe("a summary attempt may take ten minutes", () => {
  test("the limit is ten minutes, ten times the default of other operations", () => {
    expect(SUMMARY_ATTEMPT_TIMEOUT_MS).toBe(10 * 60 * 1000);
    expect(SUMMARY_ATTEMPT_TIMEOUT_MS).toBeGreaterThan(DEFAULT_ATTEMPT_TIMEOUT_MS);
  });

  test.each([
    ["a limit named by the node", 600_000, 600_000],
    ["no limit named", undefined, undefined],
  ])("the operation context carries %s", (_name, given, expected) => {
    const { step } = recordingStep(new ScriptedGenerator(answer("x")));
    const context = operationContextOf(step, agentContext([user("u1", "hi")], { turnLength: 1 }), {
      operation: OPERATIONS["summaries.session"].id,
      node: "compaction",
      trigger: OperationTrigger.Turn,
      ...(given === undefined ? {} : { timeoutMs: given }),
    });
    expect(context.timeoutMs).toBe(expected);
  });

  test("the per-turn summary node asks for it", () => {
    expect((new TurnSummary() as unknown as { timeoutMs: number }).timeoutMs).toBe(SUMMARY_ATTEMPT_TIMEOUT_MS);
  });
});
