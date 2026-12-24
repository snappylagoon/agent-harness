import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent, acquireStart, setMaxConcurrentStarts } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostEvent, IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

class CountingModel extends ScriptedGenerator {
  reached = 0;

  override async generate(context: Parameters<ScriptedGenerator["generate"]>[0]): ReturnType<ScriptedGenerator["generate"]> {
    this.reached += 1;
    return super.generate(context);
  }

  override async *stream(context: Parameters<ScriptedGenerator["stream"]>[0]): ReturnType<ScriptedGenerator["stream"]> {
    this.reached += 1;
    yield* super.stream(context);
  }
}

async function open(model: ScriptedGenerator, onEvent: (event: HostEvent) => void = () => undefined): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-launch-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: model, commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
    limits: { maxConcurrentStarts: 1 },
    onEvent,
  });
  hosts.push(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  setMaxConcurrentStarts(undefined);
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
  const stop = Date.now() + timeoutMs;
  while (Date.now() < stop) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`STALE: ${what}`);
}

async function started(host: IHost) {
  const { session } = await host.createSession({ caller: ann });
  const out = await host.startTurn({ caller: ann, sessionId: session.id, message: "hi" });
  return { sessionId: session.id, turnId: out.turn!.id };
}

describe("the launch semaphore of detached turns", () => {
  test("a start waits while every place is held, then boots when one frees", async () => {
    const model = new CountingModel(answer("done"));
    const host = await open(model);
    const held = await acquireStart();
    const { sessionId, turnId } = await started(host);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(model.reached).toBe(0);
    expect((await host.getTurn({ caller: ann, sessionId, turnId })).turn.state).toBe("pending");
    held!.release();
    await until(async () => (await host.getTurn({ caller: ann, sessionId, turnId })).turn.state === "final_answer", "the waiting turn runs");
    expect(model.reached).toBeGreaterThan(0);
  });

  test("a host that closes while a start waits drops it and reports no failure", async () => {
    const model = new CountingModel(answer("done"));
    const events: HostEvent[] = [];
    const host = await open(model, (event) => events.push(event));
    const held = await acquireStart();
    await started(host);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await host.dispose();
    held!.release();
    expect(model.reached).toBe(0);
    expect(events.filter((event) => event.kind === "failed")).toEqual([]);
  });
});
