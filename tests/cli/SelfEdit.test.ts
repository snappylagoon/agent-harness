import { describe, expect, test } from "bun:test";
import { SERVER, cli } from "./Support";
const status = { jobId: "j", requestId: "r", sessionId: "s", issueId: null, phase: "requested", revision: 0, attempt: 1,
  deadline: "2099-01-01T00:00:00.000Z", authorization: { executionMode: "trusted_same_user", worktree: true, envCopy: false, localMerge: true, restart: true }, sourceMerged: false };
describe("self-edit CLI", () => {
  test.each(["cancel", "retry"] as const)("%s passes stable command identity and the revision supplied", async kind => {
    const run = await cli(["self-edit", kind, "j", "--command-id", "cmd", "--expected-revision", "4", ...SERVER], { script: { [`self_edit.${kind}`]: status } });
    expect(run.code).toBe(0);
    expect(run.fake.calls).toMatchObject([{ method: `self_edit.${kind}`, params: { job_id: "j", command_id: "cmd", expected_revision: 4 } }]);
  });
  test("status reads one job through the SDK", async () => {
    const run = await cli(["self-edit", "status", "j", ...SERVER], { script: { "self_edit.status": status } });
    expect(run.code).toBe(0); expect(run.fake.calls[0]!.params).toEqual({ job_id: "j" });
  });
  test.each([{ args: ["cancel", "j"] }, { args: ["retry", "j", "--command-id", "c", "--expected-revision", "bad"] }])("$args makes no request", async ({ args }) => {
    const run = await cli(["self-edit", ...args, ...SERVER]); expect(run.code).toBe(2); expect(run.fake.calls).toEqual([]);
  });
  test("create validates wire JSON and calls the SDK with nested scope", async () => {
    const body = { request_id: "r", session_id: "s", deadline: status.deadline,
      target: { repo_identity: "repo", base_checkout: "/base", base_ref: "refs/heads/main", captured_base_sha: "a".repeat(40), deployment_id: "d", deployed_build_id: "old" },
      authorization: { execution_mode: "trusted_same_user", commands: [{ purpose: "gate" as const, argv: ["bun", "--no-env-file", "test"], timeout_ms: 60000 }], worktree: true, env_copy: false, local_merge: true, restart: true } };
    const run = await cli(["self-edit", "create", "--in", "-", ...SERVER], { stdin: [JSON.stringify(body)], script: { "self_edit.create": status } });
    expect(run.code).toBe(0); expect(run.fake.calls).toMatchObject([{ method: "self_edit.create", params: body }]);
  });
});
