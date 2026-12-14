import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { AUTOMATION_CEILINGS, createManagedExecutor, executorLimits, type ExecutorRequest } from "../src/index.ts";

const source = "export default async ({ page, expect }) => { await expect(page).toHaveTitle('fixture'); };";
function request(): ExecutorRequest {
  return {
    runId: "run", sessionId: "session", attemptId: "attempt", leaseEpoch: 1,
    scriptId: "script", revision: 1, source,
    sourceSha256: createHash("sha256").update(source).digest("hex"),
    inputs: {}, grantHash: "a".repeat(64), runtimeBundleSha256: "b".repeat(64),
    deadlineAt: Date.now() + 60_000, target: "windows_local",
    policy: { network: { kind: "public_origins", origins: ["https://example.com"] }, uploadFileIds: [], capture: { kind: "standard", screenshots: true, downloads: false, logs: false }, limits: { ...AUTOMATION_CEILINGS } },
  };
}

describe("managed executor S0 admission", () => {
  test.each(["windows_local", "linux_server"] as const)("%s stays unavailable despite a valid pinned request", async target => {
    const result = await createManagedExecutor().start({ ...request(), target });
    expect(result).toMatchObject({ kind: "refused", reason: "isolation_unavailable" });
  });

  test.each([
    ["empty authority", { sessionId: "" }],
    ["stale epoch", { leaseEpoch: 0 }],
    ["fractional revision", { revision: 1.5 }],
    ["source mismatch", { sourceSha256: "c".repeat(64) }],
    ["malformed grant digest", { grantHash: "wrong" }],
    ["expired deadline", { deadlineAt: 0 }],
    ["unbounded deadline", { deadlineAt: Date.now() + executorLimits.maxDurationMs * 2 }],
    ["source byte ceiling", { source: "é".repeat(executorLimits.sourceBytes) }],
    ["input byte ceiling", { inputs: { value: "x".repeat(executorLimits.inputBytes) } }],
    ["non-JSON inputs", { inputs: { value: BigInt(1) } }],
  ] satisfies Array<[string, Partial<ExecutorRequest>]>)("rejects %s", async (_label, patch) => {
    expect(await createManagedExecutor().start({ ...request(), ...patch }))
      .toMatchObject({ kind: "refused", reason: "invalid_request" });
  });
});
