/** Disposable transport/root check only. No native bootstrap, browser action, secret resolution or model call. */
import { join } from "node:path";
import { serve } from "@agent-harness/api/Serve";
import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { browserAcceptanceArguments, browserAcceptanceServeArguments } from "./Arguments";
const data = process.argv[2]!, mode = process.argv[3]!;
const acceptance = join(data, "acceptance"), fixed = browserAcceptanceArguments(["--data", data, "--browser-acceptance-mode", mode, "--browser-acceptance-dir", acceptance, ...(mode === "model" ? ["--browser-acceptance-config", join(acceptance, "configuration.json")] : [])]);
const running = await serve(browserAcceptanceServeArguments(fixed), { AGENT_HARNESS_LAUNCH_TOKEN: "synthetic-task-launch-token" }, () => {}, { defaultAgentModel: "fake:scripted", defaultPlugins: dir => consumerRows(dir) as never });
if (running === null) throw Error("disposable Serve fixture unavailable");
try {
  const good = await fetch(`${running.server.url}/healthz`, { headers: { Origin: "http://tauri.localhost" }, signal: AbortSignal.timeout(2000) });
  const foreign = await fetch(`${running.server.url}/healthz`, { headers: { Origin: "https://unapproved.invalid" }, signal: AbortSignal.timeout(2000) });
  if (good.headers.get("access-control-allow-origin") !== "http://tauri.localhost" || foreign.headers.get("access-control-allow-origin") !== null || new URL(running.server.url).hostname !== "127.0.0.1") throw Error("fixed transport admission failed");
  if (running.host.projectsBase !== join(data, "projects") || running.host.commandsDir !== join(data, "commands") || running.host.promptsDir !== join(data, "prompts")) throw Error("private root derivation failed");
  console.log(JSON.stringify({ mode, cors: true, private_roots: true, native_or_model_execution: false }));
} finally { await running.server.stop(); await running.host.dispose(); }
process.exit(0);
