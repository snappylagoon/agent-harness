import { expect, test } from "bun:test";
import { driverSourceResult, driverSourceCompletionSchema, driverSourceObservationSchema, DriverSourceOutcome } from "../../scripts/selfedit/DriverSource";
import { SelfEditPhase, selfEditDeploymentId } from "@agent-harness/core";

const envelope = { jobId: "job", startAttempt: 2 };
const receipt = { jobId: "job", attempt: 2, sessionId: "session", operationId: "operation", jobName: "Local\\selfedit-operation", processId: 7,
  creationTime: "12345", exitCode: 0, activeProcesses: 0 as const, timedOut: false, durationMs: 1 };
const result = { version: 1 as const, kind: "source_result" as const, jobId: "job", attempt: 2, revision: 15, phase: SelfEditPhase.Handoff, sourceMerged: true,
  process: { pid: receipt.processId, createdAt: receipt.creationTime } };
const reference = { path: "C:/private/native.json", digest: "a".repeat(64) };
const completionBase = { version: 2, kind: "source_completion", receipt,
  references: { manifest: reference, envelope: reference, config: reference, intent: reference, nativeReceipt: reference } };
const nativeObservation = { nativeOwner: result.process, producerController: { launchId: "controller", generation: 1, process: result.process },
  dispatch: { sourceGeneration: 2, deploymentGeneration: 4, attempt: 2 }, sealed: { sourceGeneration: 3, deploymentGeneration: 5, attempt: 2 },
  roots: { sourceRoot: "C:/private/source", deploymentRoot: "C:/private/deployment", sourceFileId: "a".repeat(48), deploymentFileId: "b".repeat(48) },
  directories: { sourceRoot: "C:/private/source", deploymentRoot: "C:/private/deployment", sourceDirectoryFileId: "c".repeat(48), deploymentDirectoryFileId: "d".repeat(48), deploymentId: selfEditDeploymentId("d".repeat(48)) },
  configuration: reference, result: reference, nativeChild: result.process };

test.each([DriverSourceOutcome.Refused, DriverSourceOutcome.Cancelled])("Source %s completion codec carries stop metadata without a returned-result shortcut", outcome => {
  const parsed = driverSourceCompletionSchema.parse({ ...completionBase, outcome });
  expect(parsed.outcome).toBe(outcome);
  expect(driverSourceCompletionSchema.safeParse({ ...completionBase, outcome, result, resultReference: reference, nativeObservation }).success).toBe(false);
});

test("Source returned completion codec requires the complete closed result/reference pair", () => {
  expect(driverSourceCompletionSchema.parse({ ...completionBase, outcome: DriverSourceOutcome.Returned, result, resultReference: reference, nativeObservation })).toMatchObject({ outcome: DriverSourceOutcome.Returned, result });
  expect(driverSourceCompletionSchema.safeParse({ ...completionBase, outcome: DriverSourceOutcome.Returned }).success).toBe(false);
});

test.each(["legacy", "missing", "counter_reversal", "partial_counter_change", "unexplained_generation", "unsealed_base_advance"])("Source observation refuses %s rather than guessing historical counters", fault => {
  const observation = structuredClone(nativeObservation);
  if (fault === "counter_reversal") observation.sealed.sourceGeneration = 1;
  if (fault === "partial_counter_change") observation.sealed.deploymentGeneration = 4;
  if (fault === "unexplained_generation") { observation.sealed.sourceGeneration = 4; observation.sealed.deploymentGeneration = 6; }
  if (fault === "unsealed_base_advance") observation.sealed.attempt = 4;
  const value = { ...completionBase, version: fault === "legacy" ? 1 : 2, outcome: DriverSourceOutcome.Returned, result, resultReference: reference,
    ...(fault === "missing" ? {} : { nativeObservation: observation }) };
  expect(driverSourceCompletionSchema.safeParse(value).success).toBe(false);
});

test("Source base-advance observation records counter history without creating a live lease shape", () => {
  const observation = driverSourceObservationSchema.parse({ ...nativeObservation, sealed: { ...nativeObservation.sealed, attempt: 3 } });
  expect(observation.sealed).toEqual({ sourceGeneration: 3, deploymentGeneration: 5, attempt: 3 });
  expect(Object.hasOwn(observation.sealed, "generation")).toBe(false);
});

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
