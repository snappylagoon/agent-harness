import { readDeploymentWitness } from "@agent-harness/api/Preflight";
import { createDeploymentControl, installDeploymentControl } from "@agent-harness/api/DeploymentControl";
import { DeploymentAdmission, DeploymentPurpose, DEPLOYMENT_BOOTSTRAP_ENV, DEPLOYMENT_GENERATION_ENV, DEPLOYMENT_RECEIPT_ENV } from "@agent-harness/api/DeploymentAdmission";
/** Disposable real API/libSQL control fixture. No providers are invoked, no ambient plugins/config read. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "@agent-harness/host";
import { AiCallerSchema } from "@agent-harness/core";
import { startApiServer, buildId } from "@agent-harness/api";
import { newSessionApprovalAsk, newSessionTurn, SessionTurnState } from "@agent-harness/sessions";
import { createBrowserControllerBridge } from "@agent-harness/api";
import { BROWSER_BOOTSTRAP_ENV,NATIVE_OWNER_REF_ENV,createBrowserNativeAssertion,privateBrowserLifecycle } from "@agent-harness/api/native/BrowserCustody";
import { BrowserControllerBootstrapWireSchema } from "@agent-harness/protocol/BrowserAutomation";
import { fromWire } from "@agent-harness/protocol";
import type { BrowserControllerBootstrap } from "@agent-harness/protocol/BrowserAutomation";
const root = process.argv[2]!; const url = `libsql:${join(root, "engine.db").replaceAll("\\", "/")}`;
const caller = AiCallerSchema.parse({ id: "fixture" });
const host = await createHost({
  plugins: [
    { id: "clock", module: "@agent-harness/plugin-clock/System" },
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url } },
    { id: "models", module: "@agent-harness/plugin-models/Inline" },
    { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
  ] as never,
  agent: { model: "fake:scripted" }, files: { kind: "local", directory: join(root, "files") }, trace: { directory: join(root, "trace"), flushSeconds: 0 },
  following: true, polling: { heartbeatSeconds: 0 }, loops: { recovery: false, embedding: false, files: false },
  auth: { authenticators: () => ["fixture"], authenticate: async (credential) => credential.token === process.env["AGENT_HARNESS_LAUNCH_TOKEN"] ? { ok: true, caller, tenant: "default", scopes: ["*"], tokenId: "fixture", by: "fixture" } : { ok: false, code: "auth_invalid", message: "refused" } },
});
const { session } = await host.createSession({ caller });
const retained = await host.withEnv(async (env) => {
  const stored = (await env.uow.sessions.get(session.id))!;
  const turn = newSessionTurn({ sessionId: session.id, originTimelineId: stored.activeTimelineId!, depth: 0, state: SessionTurnState.AwaitingApproval });
  await env.uow.turns.add(turn);
  await env.uow.timelines.append({ timelineId: stored.activeTimelineId!, turnId: turn.id, depth: 0 });
  const approval = newSessionApprovalAsk({ askId: "fixture-approval", rootSessionId: session.id, raisedSessionId: session.id, raisedTurnId: turn.id, path: [session.id], tool: "fixture_operation", createdAt: new Date() });
  await env.uow.approvalAsks.add(approval); return { turnId: turn.id, approvalId: approval.id };
});
writeFileSync(join(root, "session.json"), JSON.stringify({ sessionId: session.id, ...retained, cursor: await (await host.bus()).head(), buildId: buildId() }));
const admission = new DeploymentAdmission(process.env[DEPLOYMENT_RECEIPT_ENV]!, Number(process.env[DEPLOYMENT_GENERATION_ENV]),process.env[DEPLOYMENT_BOOTSTRAP_ENV]==="1"?DeploymentPurpose.Bootstrap:DeploymentPurpose.Job);
let browser:ReturnType<typeof privateBrowserLifecycle>|undefined;
let bridge:ReturnType<typeof createBrowserControllerBridge>|undefined;
if(process.env[BROWSER_BOOTSTRAP_ENV]){
  const native=await createBrowserNativeAssertion(process.env[NATIVE_OWNER_REF_ENV]!);
  bridge=createBrowserControllerBridge({relay:host.browserAutomationRelay,onControllerChanged:host.browserAutomationRelay.bindController,onInputsClosed:async()=>{await host.browserAutomationRelay.closeInputs();await host.browserAutomationRelay.waitForCleanup(AbortSignal.timeout(30000));},assertCleanupLive:async(reference)=>browser?browser.assertCleanupLive(reference):{active:false,...reference},assertLive:async(reference)=>browser&&admission.phase==="open"?browser.assertLive(reference):{active:false,...reference}});
  browser=privateBrowserLifecycle(bridge,native);
  await browser.install(fromWire(BrowserControllerBootstrapWireSchema,BrowserControllerBootstrapWireSchema.parse(JSON.parse(process.env[BROWSER_BOOTSTRAP_ENV]!)))as BrowserControllerBootstrap,AbortSignal.timeout(5000));
}
const server = await startApiServer({ host, deploymentAdmission: admission,...(bridge&&browser?{browserController:{...bridge,closeInputs:browser.closeInputs,prepareStop:browser.prepareStop}}:{}) });
const remove = installDeploymentControl(createDeploymentControl(host, server, admission, () => readDeploymentWitness(url),browser), (line) => console.log(line));
console.log(JSON.stringify({ event: "listening", port: new URL(server.url).port ? Number(new URL(server.url).port) : 80 }));
let closing: Promise<void> | null = null;
const stop = () => closing ??= (async () => { remove(); await server.stop(); writeFileSync(join(root, "clean-stop.json"), "{}"); process.exit(0); })();
process.stdin.on("end", () => void stop()); process.stdin.on("close", () => void stop());
