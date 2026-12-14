import { expect, test } from "bun:test";
import { runtimeWorkerEnvelopeSchema, runtimeWorkerResultSchema } from "../../scripts/selfedit/RuntimeWorker";
import { selfEditDeploymentId, SelfEditCreateSchema, SelfEditPhase, SelfEditParentPolicyState, AiCallerKind } from "@agent-harness/core";

const identity = { pid: 1234, createdAt: "123456789" }, ref = { path: "C:/disposable/metadata.json", digest: "a".repeat(64) };
const scope = { version: 1, jobId: "job", tenant: "default", deploymentId: selfEditDeploymentId("d".repeat(48)), config: ref,
  custody: { helper: { program: "C:/disposable/helper.exe", digest: ref.digest }, pipeName: "disposable",
    lease: { sourceGeneration: 1, generation: 1, owner: identity }, roots: { sourceRoot: "C:/disposable/source", deploymentRoot: "C:/disposable/deployment", sourceFileId: "a".repeat(48), deploymentFileId: "b".repeat(48) },
    directories: { sourceRoot: "C:/disposable/source", deploymentRoot: "C:/disposable/deployment", sourceDirectoryFileId: "c".repeat(48), deploymentDirectoryFileId: "d".repeat(48), deploymentId: selfEditDeploymentId("d".repeat(48)) },
    controller: { launchId: "controller", generation: 1, process: identity } }, operation: { directory: "C:/disposable/operation", intent: ref },
  engine: { launchId: "candidate", generation: 2, process: identity }, outputPath: "C:/disposable/result.json" };
const offer = { version: 1, clientTier: "desktop", connectionRef: "connection", generation: 2, process: identity, owner: identity, sourceGeneration: 1, leaseGeneration: 1,
  artifactDigest: "b".repeat(64), buildId: "build", context: { kind: "job", jobId: "job", attempt: 1, supervisorReceiptId: "receipt", sessionId: "session", cursor: 3, turnIds: ["turn"], approvalIds: [] } };

test.each(["read_job", "commit_runtime"] as const)("short runtime command %s has a closed private contract", kind => {
  const command = kind === "read_job" ? { ...scope, kind } : { ...scope, kind, journal: ref, offer };
  const parsed = runtimeWorkerEnvelopeSchema.parse(command);
  expect(parsed.kind).toBe(kind);
  expect(runtimeWorkerEnvelopeSchema.safeParse({ ...command, release: true }).success).toBe(false);
});

test.each(["missing_directories", "wrong_deployment"])("runtime directory contract refuses %s before storage", kind => {
  const command = { ...structuredClone(scope), kind: "read_job" };
  if (kind === "missing_directories") expect(runtimeWorkerEnvelopeSchema.safeParse({ ...command, custody: { ...command.custody, directories: undefined } }).success).toBe(false);
  else expect(runtimeWorkerEnvelopeSchema.safeParse({ ...command, deploymentId: "unregistered" }).success).toBe(false);
});
test.each(["bootstrap_ack", "api_fixture", "raw_caller", "unknown_custody", "missing_journal", "missing_engine_birth"])("runtime catch-up refuses %s before opening storage", failure => {
  const command: Record<string, unknown> = { ...structuredClone(scope), kind: "commit_runtime", journal: ref, offer: structuredClone(offer) };
  if (failure === "bootstrap_ack") command.offer = { ...offer, context: { kind: "bootstrap" } };
  if (failure === "api_fixture") command.offer = { ...offer, clientTier: "api_fixture" };
  if (failure === "raw_caller") command.caller = { id: "stronger", kind: "service" };
  if (failure === "unknown_custody") command.custody = { ...scope.custody, consumersStopped: true };
  if (failure === "missing_journal") delete command.journal;
  if (failure === "missing_engine_birth") command.engine = { launchId: "candidate", generation: 2 };
  expect(runtimeWorkerEnvelopeSchema.safeParse(command).success).toBe(false);
});

const terminalResult = () => {
  const costUsd = "9007199254740993.200000000000000002";
  return { version: 1 as const, kind: "job_read" as const, process: identity,
    job: { ...SelfEditCreateSchema.parse({ requestId: "request", sessionId: "session", issueId: null,
      target: { repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: scope.deploymentId, deployedBuildId: "old" },
      authorization: { executionMode: "trusted_same_user", worktree: true, envCopy: false, localMerge: true, restart: true, commands: [{ purpose: "gate", argv: ["git", "status"], timeoutMs: 1000 }] },
      deadline: "2099-01-01T00:00:00.000Z" }), jobId: "job", tenant: "default", callerId: "person", callerKind: AiCallerKind.User,
      parentPolicy: { state: SelfEditParentPolicyState.Captured, parentTurnId: "parent", startAttempt: 1, policyDigest: "f".repeat(64) },
      attempt: 1, revision: 12, leaseGeneration: 1, leaseReceiptId: "lease", appliedEventIds: [], phase: SelfEditPhase.Completed, sourceMerged: true as const, resultReceiptId: "result" },
    terminalUsage: { state: "priced" as const, scope: "terminal" as const, costUsd,
      totals: { messages: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedMessages: 0 },
      turnIds: ["parent"], turnSequences: [{ turnId: "parent", seq: 5 }] } };
};
test("Runtime result decodes a complete canonical job and exact terminal cost without inventing legacy history", () => {
  const input = terminalResult(), decoded = runtimeWorkerResultSchema.parse(input);
  expect(decoded).toEqual(input); expect(Object.hasOwn(decoded.job, "usageProvenance")).toBe(false);
  const unavailable = { ...input, terminalUsage: { state: "unavailable" as const, reason: "history_incomplete" as const } };
  expect(runtimeWorkerResultSchema.parse(unavailable).terminalUsage).toEqual(unavailable.terminalUsage);
});

test.each(["incomplete_job", "normalizing_identity", "unknown_field", "number_money", "partial_priced", "different_totals", "missing_sequence", "duplicate_turn", "as_of_scope", "unavailable_with_cost"])("Runtime result refuses %s as canonical ledger metadata", fault => {
  const value = terminalResult(); let input: unknown = value;
  if (fault === "incomplete_job") input = { ...value, job: { ...value.job, phase: SelfEditPhase.Handoff } };
  if (fault === "normalizing_identity") input = { ...value, job: { ...value.job, target: { ...value.job.target, repoIdentity: " repo" } } };
  if (fault === "unknown_field") input = { ...value, credential: "synthetic_canary" };
  if (fault === "number_money") input = { ...value, terminalUsage: { ...value.terminalUsage, costUsd: 1 } };
  if (fault === "partial_priced") input = { ...value, terminalUsage: { ...value.terminalUsage, totals: { ...value.terminalUsage.totals, unpricedMessages: 1 } } };
  if (fault === "different_totals") input = { ...value, terminalUsage: { ...value.terminalUsage, totals: { ...value.terminalUsage.totals, costUsd: "0" } } };
  if (fault === "missing_sequence") input = { ...value, terminalUsage: { ...value.terminalUsage, turnSequences: [] } };
  if (fault === "duplicate_turn") input = { ...value, terminalUsage: { ...value.terminalUsage, turnIds: ["parent", "parent"], turnSequences: [{ turnId: "parent", seq: 5 }, { turnId: "parent", seq: 5 }] } };
  if (fault === "as_of_scope") input = { ...value, terminalUsage: { ...value.terminalUsage, scope: "as_of" } };
  if (fault === "unavailable_with_cost") input = { ...value, terminalUsage: { state: "unavailable", reason: "history_incomplete", costUsd: "0" } };
  expect(runtimeWorkerResultSchema.safeParse(input).success).toBe(false);
});
