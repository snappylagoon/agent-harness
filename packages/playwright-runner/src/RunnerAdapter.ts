import { clampTimeout, ScriptLanguage, type RunRequest, type RunResult } from "@agent-harness/script-runner";
import type { ExecutorIdentity, ExecutorRequest, ExecutorResult } from "./Contract.ts";

/** Paths the host picks. The adapter never invents them (the request carries source text, not paths). */
export type RunnerPaths = { readonly file: string; readonly cwd: string; readonly dataDir: string };

/**
 * Pure map from the automation port to the shared script runner. It starts nothing:
 * `createManagedExecutor` still refuses every request until the isolation acceptance passes.
 */
export function toRunRequest(request: ExecutorRequest, paths: RunnerPaths, now: number = Date.now()): RunRequest {
  const { limits } = request.policy;
  return {
    language: ScriptLanguage.typescript,
    file: paths.file,
    cwd: paths.cwd,
    dataDir: paths.dataDir,
    input: request.inputs,
    timeoutMs: clampTimeout(Math.min(request.deadlineAt - now, limits.durationMs)),
    maxOutputBytes: limits.logBytes,
    env: [],
  };
}

function capBytes(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, "utf8");
  return bytes.length <= maxBytes ? text : bytes.subarray(0, maxBytes).toString("utf8");
}

export function toExecutorResult(identity: ExecutorIdentity, result: RunResult, logBytes: number): ExecutorResult {
  const detail = result.status === "finished" ? result.text : result.status === "failed" ? result.message : "";
  const logs = capBytes([detail, result.stderrTail].filter(part => part.length > 0).join("\n"), logBytes);
  const envelope = result.status === "finished" ? result.envelope : null;
  const outcome =
    result.status === "finished" ? (envelope?.ok ? "succeeded" : "failed")
    : result.status === "failed" ? "failed"
    : result.status === "timed_out" ? "timed_out"
    : "cancelled";
  return {
    identity,
    outcome,
    assertions: [],
    logs,
    resultJson: envelope ? JSON.stringify(envelope) : null,
    cleanup: result.status === "finished" ? "exited" : "unconfirmed",
    artifacts: [],
  };
}
