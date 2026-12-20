import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";

const mode = process.argv[2] ?? "none";
const work = mkdtempSync(join(tmpdir(), "consumer-sessions-"));
mkdirSync(join(work, "data"));
process.chdir(work);

const host = await createHost({
  plugins: join(import.meta.dir, "..", "config", "plugins.consumer.yaml"),
  baseUrl: import.meta.url,
  embedding: mode === "fake" ? { model: "fake:embed" } : "none",
  agent: { model: "fake:scripted" },
  polling: { heartbeatSeconds: 0 },
});
const caller = { id: "me", name: null, kind: "user" } as const;

try {
  const { session } = await host.createSession({ caller });
  const first = await host.generate({ caller, sessionId: session.id, message: "What time is it? Remember pelicans." });
  console.log("turn 1", first.turn.state);
  const second = await host.generate({ caller, sessionId: session.id, message: "Tell me more" });
  console.log("turn 2", second.turn.state);

  await host.addMemory({ caller, sessionId: session.id, kind: "preference", statement: "The user likes pelicans" });
  console.log("drained", JSON.stringify((await host.drain())?.claimed ?? null));

  const history = await host.searchHistory({ caller, query: "pelicans" });
  console.log("history", history.mode, history.hits.length > 0, history.semantic);
  const memory = await host.searchMemory({ caller, text: "pelicans", sessionId: session.id });
  console.log("memory", memory.hits.length > 0, memory.semantic);
  const read = await host.readHistory({ caller, sessionId: session.id, scopes: ["turn_full"], turns: { ids: [first.turn.id] } });
  console.log("read", read.turns.length, "turn");
  console.log("explain embedding:", JSON.stringify(await host.explain("embedding")));
} finally {
  await host.dispose();
}
