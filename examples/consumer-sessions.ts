import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";

// A consumer of the packages, through the host only (docs/GETTING_STARTED.md; the same run is tests/host/Consumer.test.ts):
// boot from a plugins file of package specifiers, create a session, run a scripted turn with a tool call, search memory and
// history, read a turn back. Offline: a scripted model, a libSQL file in a temp folder. `none` (the default) searches by words;
// `fake` embeds with the scripted embedder (hybrid and semantic modes).
//
//   bun examples/consumer-sessions.ts [none|fake]
const mode = process.argv[2] ?? "none";
const work = mkdtempSync(join(tmpdir(), "consumer-sessions-"));
mkdirSync(join(work, "data"));
// the plugins file names its store as ./data/consumer.db, relative to where the process runs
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
  // what the turns queued for embedding is embedded now (a long-running host would call start() instead)
  console.log("drained", JSON.stringify((await host.drain())?.claimed ?? null));

  const history = await host.searchHistory({ caller, query: "pelicans" });
  console.log("history", history.mode, history.hits.length > 0, history.semantic);
  const memory = await host.searchMemory({ caller, text: "pelicans", sessionId: session.id });
  console.log("memory", memory.hits.length > 0, memory.semantic);
  const read = await host.readHistory({ caller, sessionId: session.id, scopes: ["turn_full"], turns: { ids: [first.turn.id] } });
  console.log("read", read.turns.length, "turn");
  console.log("explain embedding:", JSON.stringify(await host.explain("embedding")));
} finally {
  // the unit first, then the kernel
  await host.dispose();
}
