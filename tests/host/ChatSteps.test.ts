import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { quietChat } from "./QuietChat";

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

/** A host on the seeded `chat` type whose scripted model asks for `current_time` `calls` times, then answers. */
async function open(calls: number): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-chatsteps-"));
  dirs.push(dir);
  const replies = [...Array.from({ length: calls }, () => ({ tools: [{ name: "current_time", input: {} }] })), "done"];
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies, cycle: false } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [BuiltinTool.CurrentTime] } },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a temp file the OS still holds
    }
  }
});

async function runTurn(host: IHost): Promise<{ state: string; tools: number }> {
  const { session } = await host.createSession({ caller: ann });
  const out = await host.startTurn({ caller: ann, sessionId: session.id, message: "go" });
  const stop = Date.now() + 20_000;
  while (Date.now() < stop) {
    const got = await host.getTurn({ caller: ann, sessionId: session.id, turnId: out.turn!.id });
    if (!["pending", "running"].includes(got.turn.state)) {
      const tools = got.messages.filter((stored) => JSON.stringify(stored.message).includes("\"tool_result\"")).length;
      return { state: got.turn.state, tools };
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("STALE: the turn did not end");
}

const setSteps = (host: IHost, maxSteps: number | null) =>
  host.updateSessionTypeSettings({ caller: ann, code: "chat", config: { agent: { budget: { maxSteps } } } as never });

describe("the seeded chat type and its step limit", () => {
  test("no limit by default: a 12-step tool loop completes", async () => {
    const host = await open(12);
    expect((await host.getSessionTypeSettings({ caller: ann, code: "chat" })).settings?.config.agent?.budget?.maxSteps).toBeNull();
    expect(await runTurn(host)).toEqual({ state: "final_answer", tools: 12 });
  });

  test.each([3, 5])("a numeric limit of %i stops the turn as exhausted after that many steps", async (limit) => {
    const host = await open(12);
    await setSteps(host, limit);
    expect(await runTurn(host)).toEqual({ state: "exhausted", tools: limit });
  });

  test("a limit raised over the code default (10) runs past 10, and switching it off again completes", async () => {
    const host = await open(12);
    await setSteps(host, 20);
    expect((await runTurn(host)).state).toBe("final_answer");
    await setSteps(host, 3);
    await setSteps(host, null);
    expect((await runTurn(host)).state).toBe("final_answer");
  });
});
