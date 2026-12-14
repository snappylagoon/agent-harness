/** Disposable real API/libSQL control fixture. No providers are invoked, no ambient plugins/config read. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "@agent-harness/host";
import { AiCallerSchema } from "@agent-harness/core";
import { startApiServer, DeploymentAdmission, DEPLOYMENT_GENERATION_ENV, DEPLOYMENT_RECEIPT_ENV, createDeploymentControl, installDeploymentControl, readDeploymentWitness } from "@agent-harness/api";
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
writeFileSync(join(root, "session.json"), JSON.stringify({ sessionId: session.id }));
const admission = new DeploymentAdmission(process.env[DEPLOYMENT_RECEIPT_ENV]!, Number(process.env[DEPLOYMENT_GENERATION_ENV]));
const server = await startApiServer({ host, deploymentAdmission: admission });
const remove = installDeploymentControl(createDeploymentControl(host, server, admission, () => readDeploymentWitness(url)), (line) => console.log(line));
console.log(JSON.stringify({ event: "listening", port: new URL(server.url).port ? Number(new URL(server.url).port) : 80 }));
let closing: Promise<void> | null = null;
const stop = () => closing ??= (async () => { remove(); await server.stop(); writeFileSync(join(root, "clean-stop.json"), "{}"); process.exit(0); })();
process.stdin.on("end", () => void stop()); process.stdin.on("close", () => void stop());
