import { expect, test } from "bun:test";
import { driverSourceResult } from "../../scripts/selfedit/DriverSource";
import { SelfEditPhase } from "@agent-harness/core";

const envelope = { jobId: "job", startAttempt: 2 };
const receipt = { jobId: "job", attempt: 2, sessionId: "session", operationId: "operation", jobName: "Local\\selfedit-operation", processId: 7,
  creationTime: "12345", exitCode: 0, activeProcesses: 0 as const, timedOut: false, durationMs: 1 };
const result = { version: 1 as const, kind: "source_result" as const, jobId: "job", attempt: 2, revision: 15, phase: SelfEditPhase.Handoff, sourceMerged: true,
  process: { pid: receipt.processId, createdAt: receipt.creationTime } };

test("Driver Source accepts only the native-birth-matched narrow Source result, including a held-parent base advance", () => {
  expect(driverSourceResult(result, envelope, receipt)).toEqual(result);
  expect(driverSourceResult({ ...result, attempt: 3 }, envelope, receipt).attempt).toBe(3);
});

test.each(["wrong_job", "old_attempt", "wrong_birth", "wrong_pid", "unknown_payload", "exit_failure", "timed_out", "missing_result"])("Driver Source refuses %s as successful completion", fault => {
  const value = structuredClone(result), native = { ...receipt };
  if (fault === "wrong_job") value.jobId = "other";
  if (fault === "old_attempt") value.attempt--;
  if (fault === "wrong_birth") value.process.createdAt = "999";
  if (fault === "wrong_pid") value.process.pid++;
  if (fault === "exit_failure") native.exitCode = 1;
  if (fault === "timed_out") native.timedOut = true;
  const input = fault === "unknown_payload" ? { ...value, credential: "synthetic_canary" } : fault === "missing_result" ? null : value;
  expect(() => driverSourceResult(input, envelope, native)).toThrow("driver_source_result_unconfirmed");
});
