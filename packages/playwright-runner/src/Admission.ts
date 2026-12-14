import { createHash } from "node:crypto";
import { AutomationTarget, automationPolicyValid, ExecutorRefusalReason, type ExecutorRequest, type ManagedExecutor, type StartReceipt } from "./Contract.ts";

const digestPattern = /^[a-f0-9]{64}$/;
export const executorLimits = {
  sourceBytes: 256 * 1024,
  inputBytes: 1024 * 1024,
  maxDurationMs: 600_000,
  logBytes: 2 * 1024 * 1024,
  resultBytes: 1024 * 1024,
  assertionCount: 5000,
} as const;

function invalidRequest(request: ExecutorRequest, now: number): boolean {
  if (!request || typeof request !== "object") return true;
  const ids = [request.runId, request.sessionId, request.attemptId, request.scriptId];
  if (ids.some(id => typeof id !== "string" || id.length === 0 || id.length > 256)) return true;
  if (!Number.isSafeInteger(request.leaseEpoch) || request.leaseEpoch < 1
    || !Number.isSafeInteger(request.revision) || request.revision < 1) return true;
  if (!Object.values(AutomationTarget).includes(request.target) || !automationPolicyValid(request.policy)) return true;
  if (!Number.isSafeInteger(request.deadlineAt) || request.deadlineAt <= now
    || request.deadlineAt - now > executorLimits.maxDurationMs) return true;
  if (typeof request.source !== "string" || Buffer.byteLength(request.source) > executorLimits.sourceBytes) return true;
  if (![request.sourceSha256, request.grantHash, request.runtimeBundleSha256]
    .every(value => typeof value === "string" && digestPattern.test(value))) return true;
  if (createHash("sha256").update(request.source).digest("hex") !== request.sourceSha256) return true;
  try {
    if (!request.inputs || typeof request.inputs !== "object" || Array.isArray(request.inputs)) return true;
    const json = JSON.stringify(request.inputs);
    if (typeof json !== "string" || Buffer.byteLength(json) > executorLimits.inputBytes) return true;
  } catch { return true; }
  return false;
}

/** S0 release gate: no caller-supplied flag, receipt or backend can enable execution. */
export function createManagedExecutor(): ManagedExecutor {
  return {
    async start(request: ExecutorRequest): Promise<StartReceipt> {
      if (invalidRequest(request, Date.now())) return {
        kind: "refused", reason: ExecutorRefusalReason.InvalidRequest,
        detail: "The immutable request, hashes or deadline are invalid.",
      };
      return {
        kind: "refused", reason: ExecutorRefusalReason.IsolationUnavailable,
        detail: "S0 OS filesystem, network, resource and process-tree isolation acceptance has not passed for this target.",
      };
    },
  };
}
