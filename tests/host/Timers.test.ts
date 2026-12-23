import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(timers: false | { everySeconds?: number } | undefined): Promise<{ host: IHost; model: ScriptedGenerator }> {
  const dir = mkdtempSync(join(tmpdir(), "host-timers-"));
  dirs.push(dir);
  const model = new ScriptedGenerator(answer("Checked."));
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: model, commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false, turns: { everySeconds: 0.1 }, ...(timers === undefined ? {} : { timers }) },
  });
  hosts.push(host);
  await host.start();
  return { host, model };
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

async function until(check: () => Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
  const stop = Date.now() + timeoutMs;
  while (Date.now() < stop) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`STALE: ${what}`);
}

const soon = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

describe("timers in a host", () => {
  test("a due timer starts one turn in its session with its template and the reference of the firing, and is done", async () => {
    const { host, model } = await open({ everySeconds: 0.2 });
    const { session } = await host.createSession({ caller: ann });
    const { timer, approval } = await host.createTimer({ caller: ann, sessionId: session.id, name: "check", schedule: { kind: "at", at: soon(1) }, template: "Check the build.", tools: ["bash"], access: "read" });
    expect(approval).toEqual({ tools: ["bash"], access: "read" });

    await until(async () => (await host.getTimer({ caller: ann, timerId: timer.id })).state === "done", "the timer fires");

    expect(await host.getTimer({ caller: ann, timerId: timer.id })).toMatchObject({ state: "done", fireCount: 1, failures: 0, error: null });
    await until(async () => (await host.listTurns({ caller: ann, sessionId: session.id })).items.length === 1, "the turn exists");
    await until(async () => model.calls >= 1, "the model is called");
    const sent = JSON.stringify(model.requests[0]);
    expect(sent).toContain("Check the build.");
    expect(sent).toContain(timer.id);
  });

  test("without the timers loop nothing fires", async () => {
    const { host } = await open(undefined);
    const { session } = await host.createSession({ caller: ann });
    const { timer } = await host.createTimer({ caller: ann, sessionId: session.id, name: "check", schedule: { kind: "at", at: soon(1) }, template: "t", tools: [], access: "read" });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect((await host.getTimer({ caller: ann, timerId: timer.id })).state).toBe("active");
  });
});
