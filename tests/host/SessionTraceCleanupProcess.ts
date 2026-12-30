// Subprocess fixture. Only disposable paths supplied by the dedicated tests are used.
import { once } from "node:events";
import { join } from "node:path";
import { createHost } from "@agent-harness/host";
import { AiErrorCode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiAgentEventKind } from "@agent-harness/agent/Authoring";
import type { TraceEvent } from "@agent-harness/sessions/Events";
import { LocalTraceStore, TraceWriter, sessionPrefix } from "@agent-harness/sessions/Trace";

const [mode, dir, id] = process.argv.slice(2);
if (!dir || !id || !["writer", "create", "admit"].includes(mode!)) throw new Error("fixture requires a known mode, disposable directory and session ID");
const ann = AiCallerSchema.parse({ id: "ann" });
if (mode === "writer") {
  const release = once(process.stdin, "data");
  class SlowStore extends LocalTraceStore {
    override async put(key: string, data: Uint8Array) { await release; await super.put(key, data); }
  }
  const held = new TraceWriter(new SlowStore(join(dir, "traces")), `${sessionPrefix(id)}turn/1/`, { putTimeout: 0.001, flushSeconds: 60 });
  held.write({ kind: AiAgentEventKind.ToolResult, seq: 1 } as unknown as TraceEvent);
  await held.close();
  console.log("ready");
  await release;
  const end = Date.now() + 2000;
  while (held.protectsTrace && Date.now() < end) await Bun.sleep(5);
  if (held.protectsTrace) throw new Error("fixture writer did not settle");
  console.log("settled");
} else {
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll(String.fromCharCode(92), "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" }, embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false },
  });
  try {
    if (mode === "admit") { console.log("ready"); await once(process.stdin, "data"); console.log("attempt"); }
    const result = await host.createSession({ caller: ann, tenant: "acme", ...(mode === "admit" ? { parentSessionId: id, parentCallId: "admission-call" } : { sessionId: id }) });
    console.log(result.created ? "created" : "existing");
  } catch (error) {
    const expected = mode === "admit" ? AiErrorCode.InvalidInput : AiErrorCode.VersionConflict;
    if ((error as { code?: string }).code !== expected) throw error;
    console.log(`refused:${expected}`);
  } finally { await host.dispose(); }
}
process.stdin.pause();
