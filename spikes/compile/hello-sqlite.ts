// Spike 1: the smallest host: a libSQL file store in a temp folder, the fake provider, one scripted turn.
//   bun spikes/compile/hello.ts
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import { bootHarness } from "@agent-harness/kernel";
import { registerModules } from "./registry";
import { driver } from "./driver-sqlite";

registerModules(driver);
const t0 = performance.now();
const work = mkdtempSync(join(tmpdir(), "compile-hello-"));
mkdirSync(join(work, "data"));
const url = (process.env.SPIKE_STORE ?? "sqlite") + ":" + join(work, "data", "hello.db").replaceAll("\\", "/");

const rows = [
    { id: "clock", module: "@agent-harness/plugin-clock/System" },
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url } },
    { id: "models", module: "@agent-harness/plugin-models/Inline" },
    { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["Hello from the scripted model."], cycle: false } },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
];
const kernel = await bootHarness({ plugins: rows });
if (process.env.SPIKE_DEBUG) for (const p of kernel.snapshot().plugins) console.log("plugin", p.id, p.status, p.error ?? "");
const host = await createHost({
  kernel,
  agent: { model: "fake:scripted" },
  polling: { heartbeatSeconds: 0 },
});
const tHost = performance.now();
const caller = { id: "me", name: null, kind: "user" } as const;
try {
  const { session } = await host.createSession({ caller });
  const turn = await host.generate({ caller, sessionId: session.id, message: "Hi" });
  const r = JSON.stringify(turn.response); const answer = r.slice(0, 120);
  console.log("state", turn.turn.state, "response", answer);
} finally {
  await host.dispose();
  try { rmSync(work, { recursive: true, force: true }); } catch (e) { console.log("rm temp (the db file stays locked after dispose on Windows):", (e as Error).message.slice(0, 40)); }
}
const mem = process.memoryUsage();
console.log(JSON.stringify({ hostMs: Math.round(tHost - t0), totalMs: Math.round(performance.now() - t0), rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576) }));
