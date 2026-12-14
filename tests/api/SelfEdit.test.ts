import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AiErrorCode } from "@agent-harness/core";
import { HARNESS_PREFIX, WireErrorCode } from "@agent-harness/protocol";
import { createClient } from "@agent-harness/client-sdk";
import { EventType } from "@agent-harness/event-bus";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { ANN, BOB, call, cleanup, startServer, type Running } from "./Support";
let running: Running;
let sessionId: string;
const route = `${HARNESS_PREFIX}/self-edit/jobs`;
const body = (requestId = "request") => ({ request_id: requestId, session_id: sessionId,
  target: { repo_identity: "repo", base_checkout: "/base", base_ref: "refs/heads/main", captured_base_sha: "a".repeat(40), deployment_id: "d", deployed_build_id: "old" },
  authorization: { execution_mode: "trusted_same_user", commands: [{ purpose: "gate" as const, argv: ["bun", "--no-env-file", "test"], timeout_ms: 60000 }], worktree: true, env_copy: false, local_merge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z" });
beforeAll(async () => { running = await startServer({ secrets: { providers: ["env"], env: {} } }); sessionId = (await running.host.createSession({ caller: ANN })).session.id; });
afterAll(cleanup);
describe("self-edit authorized REST vertical slice", () => {
  test("create returns requested without claiming capture or execution, and replay uses same job", async () => {
    const first = await call(running, "POST", route, { body: body() });
    expect(first.status).toBe(200);
    expect(first.json.data).toMatchObject({ phase: "requested", session_id: sessionId, attempt: 1, revision: 0, source_merged: false });
    expect((await call(running, "POST", route, { body: body() })).json.data).toEqual(first.json.data);
    expect(JSON.stringify(first.json.data)).not.toContain("base_checkout");
    expect(first.json.data.authorization).toMatchObject({ execution_mode: "trusted_same_user" });
    expect(first.json.data.authorization).not.toHaveProperty("commands");
  });
  test.each([
    ["agha_reader_secret", 403, WireErrorCode.ForbiddenScope], ["agha_bob_secret", 404, AiErrorCode.SelfEditNotFound],
  ])("%s cannot create work on ann's session", async (token, status, code) => {
    const result = await call(running, "POST", route, { token, body: body("access") });
    expect(result.status).toBe(status); expect(result.json.error.code).toBe(code);
  });
  test("status respects session privacy and token read scope", async () => {
    const made = await call(running, "POST", route, { body: body("private") });
    const url = `${route}/${made.json.data.job_id}`;
    expect((await call(running, "GET", url, { token: "agha_reader_secret" })).status).toBe(200);
    expect((await call(running, "GET", url, { token: "agha_bob_secret" })).status).toBe(404);
  });
  test("resolved secret argv is refused before the job or its event is persisted", async () => {
    const canary = "SYNTHETIC_SELF_EDIT_ARGV_SECRET_92713";
    await running.host.withEnv(async env => { expect(env.redactor?.register("self_edit_fixture", canary)).toBe(true); });
    const submitted = body("secret-argv"); submitted.authorization.commands[0]!.argv.push(canary);
    const result = await call(running, "POST", route, { body: submitted });
    expect(result.status).toBe(422);
    expect(result.json.error.code).toBe(AiErrorCode.SelfEditInvalid);
    expect(JSON.stringify(result.json)).not.toContain(canary);
    await running.host.withEnv(async env => { expect(await env.uow.selfEditJobs.byRequest("default", ANN.id, submitted.request_id)).toBeNull(); });
  });
  test.each(["token", "credential_ref", "phase"])("unknown %s input is refused", async key => {
    const result = await call(running, "POST", route, { body: { ...body(key), [key]: "synthetic-canary" } });
    expect(result.status).toBe(400); expect(JSON.stringify(result.json)).not.toContain("synthetic-canary");
  });
  test("SDK camelCase maps nested authorization and cancel revision through real REST", async () => {
    const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
    try {
      const made = await client.selfEdit.create({ requestId: "sdk", sessionId,
        target: { repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "d", deployedBuildId: "old" },
        authorization: { executionMode: "trusted_same_user" as const, commands: [{ purpose: "gate" as const, argv: ["bun", "--no-env-file", "test"], timeoutMs: 60000 }], worktree: true, envCopy: false, localMerge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z" });
      const cancelled = await client.selfEdit.cancel({ jobId: made.jobId, commandId: "stop", expectedRevision: made.revision });
      expect(cancelled).toMatchObject({ phase: "cancelled", sourceMerged: false, revision: 2 });
      expect(await client.selfEdit.status({ jobId: made.jobId })).toEqual(cancelled);
      await expect(client.selfEdit.retry({ jobId: made.jobId, commandId: "again", expectedRevision: cancelled.revision })).rejects.toMatchObject({ code: AiErrorCode.SelfEditConflict });
    } finally { await client.close(); }
  });
  test("host event replay preserves event identity and session privacy", async () => {
    const made = await call(running, "POST", route, { body: body("event") });
    const input = { caller: ANN, types: [EventType.SelfEditJobChanged], after: 0 };
    const first = await running.host.readEvents(input);
    const replay = await running.host.readEvents(input);
    expect(first.events.find(e => e.subject === made.json.data.job_id)?.data).toMatchObject({ session_id: sessionId, revision: 0 });
    expect(replay.events.map(e => e.id)).toEqual(first.events.map(e => e.id));
    expect((await running.host.readEvents({ ...input, caller: BOB })).events).toEqual([]);
  });
  test("failed host transaction publishes no job or event", async () => {
    let jobId = "";
    await expect(running.host.withEnv(async env => {
      const service = new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: running.host.tenant });
      const job = await service.create(ANN, { requestId: "rollback", sessionId, target: {
        repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "d", deployedBuildId: "old" },
        authorization: { executionMode: "trusted_same_user" as const, commands: [{ purpose: "gate" as const, argv: ["bun", "--no-env-file", "test"], timeoutMs: 60000 }], worktree: true, envCopy: false, localMerge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z" });
      jobId = job.jobId;
      throw new Error("fixture rollback");
    })).rejects.toThrow("fixture rollback");
    expect((await running.host.readEvents({ caller: ANN, types: [EventType.SelfEditJobChanged], after: 0 })).events.some(e => e.subject === jobId)).toBe(false);
    await expect(running.host.getSelfEditJob({ caller: ANN, jobId })).rejects.toMatchObject({ code: AiErrorCode.SelfEditNotFound });
  });
});
