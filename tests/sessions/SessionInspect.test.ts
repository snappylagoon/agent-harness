import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { quietChat } from "../host/QuietChat";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "session-inspect-"));
  dirs.push(dir);
  const call = { tools: [{ name: "current_time", input: {} }], usage: { input: 900, output: 30 } };
  const answer = { text: "The time was read.", usage: { input: 1200, output: 40 } };
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [call, answer, call, answer] } },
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
    }
  }
});

async function twoTurns(host: IHost): Promise<string> {
  const { session } = await host.createSession({ caller: ann });
  await host.generate({ caller: ann, sessionId: session.id, message: "What time is it?" });
  await host.generate({ caller: ann, sessionId: session.id, message: "And now?" });
  return session.id;
}

const DIGEST = "d".repeat(64);

/** The fake provider sends no system parts, so no snapshot is stored: give the first step of the first turn one. */
async function stampFirstStep(host: IHost, sessionId: string): Promise<void> {
  await host.withEnv(async (env) => {
    const turn = (await env.uow.turns.onTimeline((await host.listTurns({ caller: ann, sessionId })).timeline.id))[0]!;
    const usage = (await env.uow.usage.callsOfTurns([turn.id])).sort((a, b) => a.step - b.step)[0]!;
    const context = (await env.uow.usage.contextsOfTurns([turn.id])).find((row) => row.messageId === usage.messageId)!;
    await env.uow.usage.remove(turn.id, usage.messageId);
    await env.uow.usage.record(usage, []);
    await env.uow.usage.recordContext({ ...context, promptDigest: DIGEST });
    await env.uow.usage.recordPromptSnapshot({
      tenant: usage.tenant,
      digest: DIGEST,
      systemParts: [{ kind: "system", name: "instructions", text: "Be brief." }],
      tools: [{ name: "current_time", description: null, parameters: {} }],
      createdAt: null,
    });
    await env.uow.commit();
  });
}

test("two turns give their steps in order, each with usage, components, digest and calls", async () => {
  const host = await open();
  const inspected = await host.inspectSession({ caller: ann, sessionId: await twoTurns(host) });
  expect(inspected.turns).toHaveLength(2);
  for (const turn of inspected.turns) {
    expect(turn.steps.map((step) => step.step)).toEqual([...turn.steps.map((step) => step.step)].sort((a, b) => a - b));
    expect(turn.steps).toHaveLength(2);
    const [first, last] = turn.steps;
    expect(first!.inputTokens).toBe(900);
    expect(last!.outputTokens).toBe(40);
    expect(first!.components.length).toBeGreaterThan(0);
        expect(first!.calls.map((call) => [call.toolName, call.outcome])).toEqual([["current_time", "ok"]]);
    expect(first!.calls[0]!.argumentBytes).toBe(2);
    expect(last!.calls).toEqual([]);
  }
  expect(inspected.session.model).toBe(inspected.turns[1]!.steps[1]!.model);
});

test("a step stored before snapshots has a null digest", async () => {
  const host = await open();
  const inspected = await host.inspectSession({ caller: ann, sessionId: await twoTurns(host) });
  expect(inspected.turns.flatMap((turn) => turn.steps).map((step) => step.promptDigest)).toEqual([null, null, null, null]);
});

test("a stamped step names its digest, the others stay null", async () => {
  const host = await open();
  const sessionId = await twoTurns(host);
  await stampFirstStep(host, sessionId);
  const inspected = await host.inspectSession({ caller: ann, sessionId });
  expect(inspected.turns.flatMap((turn) => turn.steps).map((step) => step.promptDigest)).toEqual([DIGEST, null, null, null]);
});

test("the totals add the steps by model and the calls by tool", async () => {
  const host = await open();
  const { totals } = await host.inspectSession({ caller: ann, sessionId: await twoTurns(host) });
  expect(totals.byModel).toHaveLength(1);
  expect(totals.byModel[0]).toMatchObject({ steps: 4, inputTokens: 2 * (900 + 1200), outputTokens: 2 * 70 });
  expect(totals.byTool).toEqual([{ toolName: "current_time", calls: 2, errors: 0, argumentBytes: 4 }]);
});

test("a caller who may not view the session is refused", async () => {
  const host = await open();
  const sessionId = await twoTurns(host);
  await expect(host.inspectSession({ caller: bob, sessionId })).rejects.toMatchObject({ code: "session_not_found" });
  await expect(host.getPromptSnapshot({ caller: bob, sessionId, digest: "x" })).rejects.toMatchObject({ code: "session_not_found" });
});

test("a missing snapshot gives prompt_snapshot_not_found", async () => {
  const host = await open();
  await expect(host.getPromptSnapshot({ caller: ann, sessionId: await twoTurns(host), digest: "0".repeat(64) })).rejects.toMatchObject({ code: "prompt_snapshot_not_found" });
});

test("a stored snapshot returns its system parts and tools", async () => {
  const host = await open();
  const sessionId = await twoTurns(host);
  await stampFirstStep(host, sessionId);
  const snapshot = await host.getPromptSnapshot({ caller: ann, sessionId, digest: DIGEST });
  expect(snapshot.digest).toBe(DIGEST);
  expect(snapshot.systemParts.map((part) => part.text)).toEqual(["Be brief."]);
  expect(snapshot.tools.map((tool) => tool.name)).toEqual(["current_time"]);
});
