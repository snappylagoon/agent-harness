import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { createSession } from "@agent-harness/sessions/services/Sessions";
import { startTurn } from "@agent-harness/sessions/services/SessionTurns";

const caller = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

type Units = { readonly writes: string[]; readonly reads: string[] };

async function open(options: HostOptions): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "idle-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    ] as never,
    agent: { model: "fake:scripted" },
    ...options,
  });
  hosts.push(host);
  return host;
}

function countUnits(host: IHost): Units {
  const units: Units = { writes: [], reads: [] };
  const write = host.withEnv.bind(host);
  const read = host.withReadEnv.bind(host);
  host.withEnv = ((work, overrides, label) => (units.writes.push(label ?? "host.withEnv"), write(work, overrides, label))) as IHost["withEnv"];
  host.withReadEnv = ((work, label) => (units.reads.push(label ?? "host.withReadEnv"), read(work, label))) as IHost["withReadEnv"];
  return units;
}

async function queueTurn(host: IHost): Promise<string> {
  const { turn } = await host.withEnv(async (env) => {
    const { session } = await createSession(env, { caller, agentRef: "agent", sessionType: "chat" });
    return await startTurn(env, { caller, sessionId: session.id, message: "hello" });
  });
  return turn.id;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

describe("idle write churn", () => {
  test("an idle host opens no write transaction, only a few read probes", async () => {
    const host = await open({ loops: { turns: { everySeconds: 0.02 }, recovery: false } });
    const units = countUnits(host);
    await host.start();
    await Bun.sleep(150);
    units.writes.length = 0;
    units.reads.length = 0;
    await Bun.sleep(600);
    expect(units.writes).toEqual([]);
    expect(units.reads.length).toBeGreaterThan(0);
    expect(units.reads.length).toBeLessThan(12);
    expect(new Set(units.reads)).toEqual(new Set(["turns.pending"]));
  });

  test("a turn queued after the loop backed off starts within a second", async () => {
    const host = await open({ worker: "w-1", loops: { turns: { everySeconds: 0.02 }, recovery: false } });
    await host.start();
    await Bun.sleep(400);
    const turnId = await queueTurn(host);
    const queuedAt = Date.now();
    let claimedBy: string | null = null;
    while (claimedBy === null && Date.now() - queuedAt < 1000) {
      await Bun.sleep(20);
      claimedBy = await host.withReadEnv(async (env) => (await env.uow.turns.get(turnId))?.claimedBy ?? null);
    }
    expect(claimedBy).toBe("w-1");
  });

  test("with no embedding work, a burst of writes opens at most one drain", async () => {
    const host = await open({ embedding: { model: "fake:embed" }, loops: { embedding: { everySeconds: 30 }, recovery: false } });
    const units = countUnits(host);
    await host.start();
    await Bun.sleep(150);
    units.writes.length = 0;
    for (let one = 0; one < 3; one += 1) {
      await host.withEnv((env) => createSession(env, { caller, agentRef: "agent", sessionType: "chat" }));
    }
    await Bun.sleep(300);
    expect(units.writes.filter((label) => label === "embedding.drain").length).toBeLessThanOrEqual(1);
  });
});
