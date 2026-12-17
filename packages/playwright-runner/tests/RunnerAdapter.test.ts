import { describe, expect, test } from "bun:test";
import type { RunResult } from "@agent-harness/script-runner";
import { AUTOMATION_CEILINGS, toExecutorResult, toRunRequest, type ExecutorRequest } from "../src/index.ts";

const identity = { runId: "run", sessionId: "session", attemptId: "attempt", leaseEpoch: 1 };
const paths = { file: "/w/script.ts", cwd: "/w", dataDir: "/w/data" };
const base = { durationMs: 5, stderrTail: "" };
function request(over: Partial<ExecutorRequest> = {}): ExecutorRequest {
  return {
    ...identity, scriptId: "script", revision: 1, source: "x", sourceSha256: "a".repeat(64),
    inputs: { a: 1 }, grantHash: "a".repeat(64), runtimeBundleSha256: "b".repeat(64),
    deadlineAt: 100_000, target: "windows_local",
    policy: { network: { kind: "public_origins", origins: [] }, uploadFileIds: [], capture: { kind: "standard", screenshots: false, downloads: false, logs: false }, limits: { ...AUTOMATION_CEILINGS } },
    ...over,
  };
}
const finished = (envelope: { ok: boolean; text: string; files: string[] } | null): RunResult =>
  ({ ...base, status: "finished", envelope, unstructured: envelope === null, text: envelope?.text ?? "raw", cutBytes: 0 });

describe("script runner adapter", () => {
  test.each([
    ["ok envelope", finished({ ok: true, text: "done", files: [] }), "succeeded", "exited", true],
    ["not ok envelope", finished({ ok: false, text: "bad", files: [] }), "failed", "exited", true],
    ["no envelope", finished(null), "failed", "exited", false],
    ["failed", { ...base, status: "failed", exitCode: 1, message: "boom" } as RunResult, "failed", "unconfirmed", false],
    ["timed out", { ...base, status: "timed_out", timeoutMs: 10 } as RunResult, "timed_out", "unconfirmed", false],
    ["aborted", { ...base, status: "aborted" } as RunResult, "cancelled", "unconfirmed", false],
  ] as const)("%s", (_name, result, outcome, cleanup, hasJson) => {
    const mapped = toExecutorResult(identity, result, 1024);
    expect(mapped).toMatchObject({ identity, outcome, cleanup, assertions: [], artifacts: [] });
    expect(mapped.resultJson !== null).toBe(hasJson);
  });

  test("logs are text plus stderr, capped to the log limit", () => {
    const result = { ...finished({ ok: true, text: "abcdef", files: [] }), stderrTail: "err" } as RunResult;
    expect(toExecutorResult(identity, result, 100).logs).toBe("abcdef\nerr");
    expect(toExecutorResult(identity, result, 4).logs).toBe("abcd");
  });

  test.each([
    ["deadline is nearer", 100_000, 40_000, 60_000],
    ["limit is nearer", 1_000_000, 40_000, 600_000],
    ["deadline passed: at least 1 ms", 100, 40_000, 1],
  ])("timeout clamp: %s", (_name, deadlineAt, now, expected) => {
    const run = toRunRequest(request({ deadlineAt }), paths, now);
    expect(run.timeoutMs).toBe(expected);
    expect(run).toMatchObject({ language: "typescript", input: { a: 1 }, env: [], maxOutputBytes: AUTOMATION_CEILINGS.logBytes, ...paths });
  });
});
