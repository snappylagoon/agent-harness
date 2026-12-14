import { DeploymentAdmission, DeploymentAdmissionPhase } from "@agent-harness/api/DeploymentAdmission";
import { afterEach, expect, test } from "bun:test";
import { startApiServer } from "@agent-harness/api";
import { AiCallerSchema } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import type { ApiServer } from "@agent-harness/api";
import { WireErrorCode } from "@agent-harness/protocol";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { ANN, call, cleanup, startServer } from "./Support";

const servers: ApiServer[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await server.stop(); await cleanup(); });
test.each([
  {origin:"http://tauri.localhost",verb:"GET",status:204,cors:true},
  {origin:"http://tauri.localhost",verb:"POST",status:503,cors:false},
  {origin:"https://foreign.invalid",verb:"GET",status:405,cors:false},
])("probation browser preflight $origin $verb keeps write admission closed",async({origin,verb,status,cors})=>{
  const admission=new DeploymentAdmission("browser-preflight",1);let starts=0;
  const host={tenant:"default",start:async()=>{starts++;},dispose:async()=>undefined}as unknown as IHost;
  const server=await startApiServer({host,deploymentAdmission:admission,corsOrigins:["http://tauri.localhost"]});servers.push(server);
  const response=await fetch(`${server.url}/healthz`,{method:"OPTIONS",headers:{Origin:origin,"Access-Control-Request-Method":verb,"Access-Control-Request-Headers":"authorization"}});
  expect(response.status).toBe(status);expect(response.headers.get("access-control-allow-origin")).toBe(cors?origin:null);expect(starts).toBe(0);expect(admission.acceptedUserWrites).toBe(false);
});
test("probation defers background start and refuses writes until the private matching release", async () => {
  let starts = 0;
  const host = { tenant: "default", start: async () => { starts++; }, dispose: async () => undefined,
    getSession: async () => ({ session: { id: "fixture-session" } }), listTurns: async () => ({ items: [] }), listPendingApprovals: async () => [], bus: async () => ({ head: async () => 7 }),
  } as unknown as IHost;
  const admission = new DeploymentAdmission("receipt:fixture", 1);
  const server = await startApiServer({ host, deploymentAdmission: admission }); servers.push(server);
  expect(starts).toBe(0);
  expect((await fetch(`${server.url}/healthz`)).status).toBe(200);
  const request = { method: "sessions.create", params: {}, caller: { caller: AiCallerSchema.parse({ id: "fixture" }), tenant: "default", scopes: ["*"] } };
  expect(await server.dispatch(request)).toMatchObject({ ok: false, error: { code: WireErrorCode.ShuttingDown } });
  expect((await fetch(`${server.url}/api/v1/ai/chat/completions`, { method: "POST", body: "{}" })).status).toBe(503);
  await expect(server.releaseDeployment("receipt:stale")).rejects.toThrow("deployment_receipt_stale");
  await expect(server.releaseDeployment("receipt:fixture")).rejects.toThrow("deployment_ack_required");
  const proof = await server.probeDeployment("receipt:fixture", { caller: request.caller.caller, generation: 1, sessionId: "fixture-session", cursor: 5 });
  expect(server.acknowledgeDeployment("receipt:fixture", proof)).toEqual({ generation: 1, sessionId: "fixture-session", cursor: 7 });
  expect(admission.acceptedUserWrites).toBe(false);
  await server.releaseDeployment("receipt:fixture");
  await server.releaseDeployment("receipt:fixture");
  expect(starts).toBe(1);
  expect(admission.acceptedUserWrites).toBe(true);
  await server.freezeDeployment(1000);
  expect(admission.phase).toBe(DeploymentAdmissionPhase.Frozen);
  expect(await server.dispatch(request)).toMatchObject({ ok: false, error: { code: WireErrorCode.ShuttingDown } });
});

test.each(["freeze", "start_failure"])("%s during release never admits a stale completion", async (event) => {
  const admission = new DeploymentAdmission("fixture", 1);
  const proof = admission.recordContinuity("fixture", { generation: 1, sessionId: "session", cursor: 1 }); admission.acknowledge("fixture", proof);
  let complete!: () => void;
  const released = admission.release("fixture", () => new Promise<void>((resolve, reject) => {
    complete = () => event === "start_failure" ? reject(new Error("fixture_start_failed")) : resolve();
  }));
  if (event === "freeze") admission.freeze();
  complete();
  await expect(released).rejects.toThrow();
  expect(admission.phase).toBe(DeploymentAdmissionPhase.Frozen);
  expect(admission.permits("sessions.create")).toBe(false);
});
test.each(["generation", "sessionId", "cursor"] as const)("stale ACK %s cannot release probation", async (field) => {
  const admission = new DeploymentAdmission("fixture", 1);
  const proof = admission.recordContinuity("fixture", { generation: 1, sessionId: "session", cursor: 1 });
  const changed = { ...proof, [field]: field === "sessionId" ? "another-session" : 2 };
  expect(() => admission.acknowledge("fixture", changed)).toThrow();
  await expect(admission.release("fixture", async () => undefined)).rejects.toThrow("deployment_ack_required");
});
test("probation continuity uses the existing authenticated session and durable bus access checks", async () => {
  const admission = new DeploymentAdmission("continuity-fixture", 7);
  const running = await startServer({}, { deploymentAdmission: admission });
  const { session } = await running.host.createSession({ caller: ANN });
  const read = await call(running, "GET", `${HARNESS_PREFIX}/sessions/${session.id}`);
  expect(read.response.status).toBe(200);
  const anonymous = await call(running, "GET", `${HARNESS_PREFIX}/sessions/${session.id}`, { token: null });
  expect(anonymous.response.status).toBe(401);
  const proof = await running.server.probeDeployment("continuity-fixture", { caller: ANN, sessionId: session.id, generation: 7, cursor: 0 });
  expect(proof).toMatchObject({ generation: 7, sessionId: session.id });
  running.server.acknowledgeDeployment("continuity-fixture", proof);
  expect(admission.acceptedUserWrites).toBe(false);
});
