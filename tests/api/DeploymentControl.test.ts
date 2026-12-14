import { readDeploymentWitness } from "@agent-harness/api/Preflight";
import { createDeploymentControl } from "@agent-harness/api/DeploymentControl";
import { DeploymentAdmission, DeploymentPurpose } from "@agent-harness/api/DeploymentAdmission";
import { afterEach, expect, test } from "bun:test";

import { ANN, cleanup, startServer } from "./Support";
import { join } from "node:path";
afterEach(cleanup);
test("private continuity ACK leaves writes closed until explicit release and exact retry is idempotent", async () => {
  const admission = new DeploymentAdmission("connection-fixture", 3);
  const running = await startServer({}, { deploymentAdmission: admission });
  const { session } = await running.host.createSession({ caller: ANN });
  const control = createDeploymentControl(running.host, running.server, admission, () => readDeploymentWitness(`libsql:${join(running.dir, "api.db")}`));
  const base = { receipt_id: "connection-fixture", generation: 3, deadline: Date.now() + 2000 };
  const request = { ...base, request_id: "probe-fixture", kind: "probe" as const, caller: ANN, session_id: session.id, cursor: 0 };
  const proof = await control(request);
  expect(proof.ok).toBe(true);
  if (!proof.ok || proof.kind !== "probe") throw new Error("fixture_probe_failed");
  expect(await control(request)).toEqual(proof);
  const expected=structuredClone(proof);const mutable=await control(request);if(mutable.ok&&mutable.kind==="probe")mutable.data.cursor+=99;
  expect(await control(request)).toEqual(expected);
  expect(await control({ ...request, cursor: 1 })).toMatchObject({ ok: false, code: "refused" });
  expect(await control({ ...base, request_id: "ack-fixture", kind: "ack", session_id: session.id, cursor: proof.data.cursor })).toMatchObject({ ok: true, kind: "ack" });
  expect(admission.acceptedUserWrites).toBe(false);
  expect(await control({ ...base, request_id: "release-fixture", kind: "release" })).toMatchObject({ ok: true, data: { phase: "open" } });
  expect(admission.acceptedUserWrites).toBe(true);
});
test.each(["generation", "deadline"] as const)("private stale %s control cannot change admission", async (field) => {
  const admission = new DeploymentAdmission("fixture", 1); const running = await startServer({}, { deploymentAdmission: admission });
  const control = createDeploymentControl(running.host, running.server, admission, () => { throw new Error("not_reached"); });
  expect(await control({ request_id: "stale", receipt_id: "fixture", generation: field === "generation" ? 2 : 1, deadline: field === "deadline" ? Date.now() - 1 : Date.now() + 1000, kind: "release" })).toMatchObject({ ok: false });
  expect(admission.phase).toBe("probation");
});
test("private freeze captures a real acknowledged SQLite event after drain", async () => {
  const admission = new DeploymentAdmission("fixture", 1); const running = await startServer({}, { deploymentAdmission: admission });
  await running.host.createSession({ caller: ANN });
  const control = createDeploymentControl(running.host, running.server, admission, () => readDeploymentWitness(`libsql:${join(running.dir, "api.db")}`));
  expect(await control({ request_id: "freeze", receipt_id: "fixture", generation: 1, deadline: Date.now() + 3000, kind: "freeze", caller: ANN, artifact_digest: "a".repeat(64) })).toMatchObject({ ok: true, kind: "freeze", data: { witness: { event_seq: expect.any(Number), event_id: expect.any(String) } } });
  expect(admission.phase).toBe("frozen");
});
test("release deadline freezes admission before a late background start can complete", async () => {
  const admission = new DeploymentAdmission("fixture", 1); const running = await startServer({}, { deploymentAdmission: admission });
  const proof = admission.recordContinuity("fixture", { generation: 1, sessionId: "fixture-session", cursor: 1 }); admission.acknowledge("fixture", proof);
  let finish!: () => void;
  running.host.start = () => new Promise<void>((resolve) => { finish = resolve; });
  const control = createDeploymentControl(running.host, running.server, admission, () => { throw new Error("not_reached"); });
  expect(await control({ request_id: "release", receipt_id: "fixture", generation: 1, deadline: Date.now() + 30, kind: "release" })).toMatchObject({ ok: false });
  finish(); await Bun.sleep(5);
  expect(admission.phase).toBe("frozen"); expect(admission.acceptedUserWrites).toBe(false);
});
test("private request capacity refuses new commands without evicting an accepted replay", async () => {
  const admission = new DeploymentAdmission("fixture", 1); const running = await startServer({}, { deploymentAdmission: admission });
  const control = createDeploymentControl(running.host, running.server, admission, () => { throw new Error("not_reached"); });
  const first = { request_id: "observe-0", receipt_id: "fixture", generation: 1, deadline: Date.now() + 5000, kind: "observe" as const };
  const result = await control(first);
  for (let i = 1; i < 64; i++) await control({ ...first, request_id: `observe-${i}` });
  expect(await control({ ...first, request_id: "overflow", kind: "release" })).toMatchObject({ ok: false, code: "refused" });
  expect(await control(first)).toEqual(result); expect(admission.phase).toBe("probation");
});
test.each([DeploymentPurpose.Job,DeploymentPurpose.Bootstrap])("%s purpose cannot substitute bootstrap ACK for accepted-job continuity",async(purpose)=>{
  const admission=new DeploymentAdmission("fixture",1,purpose);const running=await startServer({},{deploymentAdmission:admission});
  const control=createDeploymentControl(running.host,running.server,admission,()=>{throw new Error("not_reached");});
  const reply=await control({request_id:"bootstrap-ack",receipt_id:"fixture",generation:1,deadline:Date.now()+1000,kind:"bootstrap_ack"});
  expect(reply.ok).toBe(purpose===DeploymentPurpose.Bootstrap);
  expect(admission.acceptedUserWrites).toBe(false);
  if(purpose===DeploymentPurpose.Bootstrap){
    expect(()=>admission.recordContinuity("fixture",{generation:1,sessionId:"invented-session",cursor:0})).toThrow("deployment_continuity_stale");
    expect(await control({request_id:"bootstrap-release",receipt_id:"fixture",generation:1,deadline:Date.now()+1000,kind:"release"})).toMatchObject({ok:true});
  }else await expect(running.server.releaseDeployment("fixture")).rejects.toThrow("deployment_ack_required");
});
