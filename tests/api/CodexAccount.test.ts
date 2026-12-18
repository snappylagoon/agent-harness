import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, cleanup, startServer } from "./Support";

afterAll(cleanup);
const dir = mkdtempSync(join(tmpdir(), "codex-host-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a session's Codex choice reaches the native account model through the normal host", async () => {
  const recorded = join(dir, "thread.json");
  const running = await startServer({ plugins: [
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
    { id: "models", module: "@agent-harness/plugin-models/Inline" },
    { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "codex", module: "@agent-harness/plugin-harnesses/Codex", options: { allowAmbientLogin: true, command: [process.execPath, join(import.meta.dir, "../harnesses/CodexAppServerStub.ts"), "account", recorded] } },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
  ] as never });
  const created = await call(running, "POST", "/api/v1/harness/sessions", {});
  const sessionId = created.json.data.session.id;
  await call(running, "PUT", `/api/v1/harness/sessions/${sessionId}/settings`, { body: { config: { harness: "codex" } } });
  const start = await call(running, "POST", `/api/v1/harness/sessions/${sessionId}/turns`, { body: { message: "answer", settings: { generation: { text: { model: "native-one" } } } } });
  const turnId = start.json.data.turn.id;
  const deadline = Date.now() + 10_000;
  for (;;) {
    const result = await call(running, "GET", `/api/v1/harness/sessions/${sessionId}/turns/${turnId}`);
    if (!["pending", "running"].includes(result.json.data.turn.state)) {
      expect(result.json.data.turn).toMatchObject({ state: "final_answer", harness: "codex", model: "native-one" });
      expect(JSON.parse(readFileSync(recorded, "utf8"))).toMatchObject({ model: "native-one", modelProvider: "openai" });
      break;
    }
    if (Date.now() > deadline) throw new Error("STALE: Codex host turn");
    await Bun.sleep(25);
  }
}, 20_000);
