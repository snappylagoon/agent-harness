// Spike 4: the sidecar shape in one program: the host (libSQL file store, local file store, the shipped extractors, the fake provider),
// the server (REST and WebSocket on a random loopback port) and the token check.
//   SPIKE_TOKEN=secret [SPIKE_DATA=folder] bun sidecar.ts
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import { bootHarness } from "@agent-harness/kernel";

import { PAGE } from "./page";
import { registerModules } from "./registry";
import { driver } from "./driver-libsql";
import { startServer } from "./serve";

const token = process.env.SPIKE_TOKEN;
if (!token) throw new Error("SPIKE_TOKEN is required");
const started = performance.now();
registerModules(driver);

const ownData = process.env.SPIKE_DATA === undefined;
const data = process.env.SPIKE_DATA ?? mkdtempSync(join(tmpdir(), "sidecar-data-"));
mkdirSync(join(data, "files"), { recursive: true });
const slash = (p: string): string => p.replaceAll("\\", "/");

const kernel = await bootHarness({
  plugins: [
    { id: "clock", module: "@agent-harness/plugin-clock/System" },
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash(join(data, "agent.db"))}` } },
    { id: "models", module: "@agent-harness/plugin-models/Inline" },
    { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["Hello from the sidecar."], cycle: true } },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
  ],
});
for (const p of kernel.snapshot().plugins) if (p.status !== "active") console.log("plugin", p.id, p.status, p.error ?? "");
const host = await createHost({
  kernel,
  agent: { model: "fake:scripted" },
  polling: { heartbeatSeconds: 0 },
  files: { kind: "local", directory: slash(join(data, "files")) },
  extractors: true,
});
const caller = { id: "me", name: null, kind: "user" } as const;
let sessionId: string | undefined;
const session = async (): Promise<string> => (sessionId ??= (await host.createSession({ caller })).session.id);

const server = startServer({
  token,
  page: PAGE,
  routes: {
    "POST /api/v1/harness/report": async (req) => {
      console.log(JSON.stringify({ event: "report", text: await req.text() }));
      return Response.json({ ok: true });
    },
    "POST /api/v1/harness/turn": async (req) => {
      const { message } = (await req.json()) as { message: string };
      const turn = await host.generate({ caller, sessionId: await session(), message });
      server.emit({ kind: "turn", state: turn.turn.state });
      return Response.json({ state: turn.turn.state });
    },
    "POST /api/v1/harness/attach": async (req) => {
      const url = new URL(req.url);
      const bytes = new Uint8Array(await req.arrayBuffer());
      const file = await host.attach({
        caller,
        sessionId: await session(),
        name: url.searchParams.get("name") ?? "f",
        mediaType: url.searchParams.get("type") ?? "application/octet-stream",
        data: bytes,
      });
      const drained = await host.drain();
      const files = await host.listFiles({ caller, sessionId: await session() });
      const now = files.find((f) => f.id === file.id);
      server.emit({ kind: "file", state: (now as any)?.ingestState });
      return Response.json({ attached: (file as any).ingestState, after: now, extraction: drained?.extraction ?? null });
    },
  },
  onShutdown: async () => {
    await host.dispose();
    if (ownData) {
      try {
        rmSync(data, { recursive: true, force: true });
      } catch {
        // the db file stays locked on Windows until the process ends
      }
    }
  },
});
console.log(JSON.stringify({ event: "ready", readyMs: Math.round(performance.now() - started), rssMB: Math.round(process.memoryUsage().rss / 1048576) }));
