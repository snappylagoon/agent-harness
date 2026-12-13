import { describe, expect, test } from "bun:test";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { AiNodeOutput, AiOutcome } from "@agent-harness/agent/engine/Node";
import { AiHarnessSignalSchema, aiHarnessEnd } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome, aiTurnOutcomeHasNoCause } from "@agent-harness/agent/records/Outcome";
import { AiTurnEnd, aiTurnEndOf } from "@agent-harness/agent/records/TurnEnd";
import { delegateOutcomeOf } from "@agent-harness/agent/Delegates";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import type { AiSuspension } from "@agent-harness/agent/records/Suspension";

const ERROR = aiCallError({ kind: AiCallErrorKind.Request, code: "boom", message: "no", retryable: false });
const SUSPENSION = { node: "approval" } as unknown as AiSuspension;

describe("AiTurnEnd: one member per status, the JSON the flat records always had", () => {
  const table: readonly { status: AiTurnOutcome; end: ReturnType<typeof aiTurnEndOf>; present: readonly string[]; hasCause: boolean }[] = [
    { status: AiTurnOutcome.Completed, end: aiTurnEndOf(AiTurnOutcome.Completed, { error: ERROR, reason: "x" }), present: [], hasCause: false },
    { status: AiTurnOutcome.Failed, end: aiTurnEndOf(AiTurnOutcome.Failed, { error: ERROR, exhaustedBy: "cost" }), present: ["error"], hasCause: true },
    { status: AiTurnOutcome.Canceled, end: aiTurnEndOf(AiTurnOutcome.Canceled, { error: ERROR }), present: ["reason"], hasCause: true },
    { status: AiTurnOutcome.Exhausted, end: aiTurnEndOf(AiTurnOutcome.Exhausted, { error: ERROR }), present: ["exhaustedBy", "reason"], hasCause: true },
    { status: AiTurnOutcome.Suspended, end: aiTurnEndOf(AiTurnOutcome.Suspended, { suspension: SUSPENSION, error: ERROR }), present: ["suspension", "reason"], hasCause: false },
  ];
  for (const { status, end, present, hasCause } of table) {
    test(`${status}: carries only what the status allows`, () => {
      expect(end.status).toBe(status);
      expect(Object.keys(end).sort()).toEqual(["cause", "error", "exhaustedBy", "reason", "status", "suspension"]);
      for (const key of ["error", "exhaustedBy", "reason", "suspension"] as const) {
        expect(end[key] !== null).toBe(present.includes(key));
      }
      expect(end.cause !== null).toBe(hasCause);
      expect(aiTurnOutcomeHasNoCause(status)).toBe(!hasCause);
    });
  }

  test("a failed end without an error, and a suspended one without a suspension, are refused", () => {
    expect(() => aiTurnEndOf(AiTurnOutcome.Failed)).toThrow("carries its error");
    expect(() => aiTurnEndOf(AiTurnOutcome.Suspended)).toThrow("carries its suspension");
  });

  test("an exhausted end without a dimension is steps; a canceled one without a reason says canceled", () => {
    expect(aiTurnEndOf(AiTurnOutcome.Exhausted)).toMatchObject({ exhaustedBy: "steps", reason: "steps spent" });
    expect(aiTurnEndOf(AiTurnOutcome.Canceled)).toMatchObject({ reason: "canceled" });
    expect(AiTurnEnd.completed().cause).toBeNull();
  });
});

describe("a harness end refuses the combinations its status does not allow", () => {
  const harnessEnd = (fields: Record<string, unknown>) => AiHarnessSignalSchema.safeParse({ signal: "harness_end", ...fields }).success;
  const table: readonly { name: string; fields: Record<string, unknown>; ok: boolean }[] = [
    { name: "completed alone", fields: { status: "completed" }, ok: true },
    { name: "failed with an error", fields: { status: "failed", error: ERROR }, ok: true },
    { name: "exhausted with a dimension", fields: { status: "exhausted", exhaustedBy: "cost" }, ok: true },
    { name: "a dimension on a failed end", fields: { status: "failed", exhaustedBy: "cost" }, ok: false },
    { name: "an error on a completed end", fields: { status: "completed", error: ERROR }, ok: false },
    { name: "an error on a canceled end", fields: { status: "canceled", error: ERROR }, ok: false },
    { name: "suspended: a harness cannot wait across a resume", fields: { status: "suspended" }, ok: false },
  ];
  for (const { name, fields, ok } of table) {
    test(name, () => {
      expect(harnessEnd(fields)).toBe(ok);
    });
  }

  test("the constructor produces the JSON the wire always had", () => {
    expect(aiHarnessEnd(AiTurnOutcome.Exhausted, { exhaustedBy: "steps" })).toEqual({
      signal: "harness_end",
      status: "exhausted",
      error: null,
      reason: null,
      exhaustedBy: "steps",
      cause: null,
    });
  });
});

describe("a node output is one member per outcome", () => {
  test("success, failed, canceled, suspended carry their own fields", () => {
    expect(AiNodeOutput.success()).toMatchObject({ outcome: AiOutcome.Success, error: null, waiting: [] });
    expect(AiNodeOutput.failed(ERROR)).toMatchObject({ outcome: AiOutcome.Failed, error: ERROR });
    expect(AiNodeOutput.canceled("stop")).toMatchObject({ outcome: AiOutcome.Canceled, reason: "stop", error: null });
    expect(() => AiNodeOutput.suspended([])).toThrow("exactly when it suspends");
  });
});

describe("a delegate's response is a tool outcome, one per turn outcome", () => {
  const response = (status: string, extra: object = {}): AiAgentResponse =>
    ({ status, reason: null, exhaustedBy: null, answer: null, output: [], ...extra }) as unknown as AiAgentResponse;
  const table: readonly { status: AiTurnOutcome; extra: object; kind: "completed" | "failed"; code: string | null }[] = [
    { status: AiTurnOutcome.Completed, extra: {}, kind: "completed", code: null },
    { status: AiTurnOutcome.Canceled, extra: { reason: "stop" }, kind: "failed", code: "subagent_canceled" },
    { status: AiTurnOutcome.Exhausted, extra: { exhaustedBy: "cost" }, kind: "failed", code: "subagent_exhausted" },
    { status: AiTurnOutcome.Suspended, extra: {}, kind: "failed", code: "subagent_suspended" },
    { status: AiTurnOutcome.Failed, extra: {}, kind: "failed", code: "subagent_failed" },
  ];
  for (const { status, extra, kind, code } of table) {
    test(status, () => {
      const outcome = delegateOutcomeOf("helper", response(status, extra));
      expect(outcome.kind).toBe(kind);
      if (outcome.kind === "failed") {
        expect(outcome.error.code).toBe(code as string);
      }
    });
  }

  test("a status outside the enum is a bug, not a failed sub-agent", () => {
    expect(() => delegateOutcomeOf("helper", response("paused"))).toThrow("unhandled turn outcome");
  });
});
