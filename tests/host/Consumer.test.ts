import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { quietChat } from "./QuietChat";
import { createHost } from "@agent-harness/host";

const plugins = join(import.meta.dir, "..", "..", "config", "plugins.consumer.yaml");
const caller = { id: "me", name: null, kind: "user" } as const;
const home = process.cwd();
const work = mkdtempSync(join(tmpdir(), "consumer-"));

beforeAll(() => {
  mkdirSync(join(work, "data"));
  process.chdir(work);
});

afterAll(() => {
  process.chdir(home);
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
  }
});

test.each([
  ["none", "none" as const, false],
  ["fake", { model: "fake:embed" }, true],
])("a consumer runs a session through the host only, embedding %s", async (_name, embedding, semantic) => {
  const host = await createHost({ plugins, baseUrl: import.meta.url, embedding, agent: { model: "fake:scripted" }, polling: { heartbeatSeconds: 0 } });
  await quietChat(host);
  try {
    const { session } = await host.createSession({ caller });
    const first = await host.generate({ caller, sessionId: session.id, message: "What time is it? Remember pelicans." });
    const second = await host.generate({ caller, sessionId: session.id, message: "Tell me more" });
    expect([first.turn.state, second.turn.state]).toEqual(["final_answer", "final_answer"]);

    await host.addMemory({ caller, sessionId: session.id, kind: "preference", statement: "The user likes pelicans" });
    expect((await host.drain())?.claimed ?? null).toEqual(semantic ? expect.any(Number) : null);

    const history = await host.searchHistory({ caller, query: "pelicans" });
    expect(history.hits.length).toBeGreaterThan(0);
    expect(history.semantic).toBe(semantic);
    const memory = await host.searchMemory({ caller, text: "pelicans", sessionId: session.id });
    expect(memory.hits.length).toBeGreaterThan(0);
    expect(memory.semantic).toBe(semantic);

    const read = await host.readHistory({ caller, sessionId: session.id, scopes: ["turn_full"], turns: { ids: [first.turn.id] } });
    expect(read.turns).toHaveLength(1);
    expect(JSON.stringify(read.turns[0])).toContain("current_time");

    expect((await host.explain("embedding")).value).toBe(semantic ? "fake:embed" : "none");
    expect((await host.doctor()).missing).toEqual([]);
  } finally {
    await host.dispose();
  }
});
