import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { quietChat } from "./QuietChat";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";

// `measureContext`: what a session would send now, part by part (the composition stored with its last call, else the stored transcript).

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(options: Partial<HostOptions> = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-context-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [{ tools: [{ name: "current_time", input: {} }], usage: { input: 900, output: 30 } }, { text: "The time was read.", usage: { input: 1200, output: 40 } }] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [BuiltinTool.CurrentTime] } },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    ...options,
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
      // a file the OS still holds is a temp file: left for it
    }
  }
});

async function withTurn(host: IHost): Promise<string> {
  const { session } = await host.createSession({ caller: ann });
  await host.generate({ caller: ann, sessionId: session.id, message: "What time is it?" });
  return session.id;
}

const CALLS = [{ tools: [{ name: "current_time", input: {} }], usage: { input: 900, output: 30 } }, { text: "The time was read.", usage: { input: 1200, output: 40 } }];

test("the last call's stored composition is measured with no trace store: its parts add up to the provider's count of that request", async () => {
  const host = await open();
  const measured = await host.measureContext({ caller: ann, sessionId: await withTurn(host) });
  expect(measured.source).toBe("last_request");
  expect(measured.reported).toBe(true);
  expect(measured.totalTokens).toBe(CALLS[1]!.usage.input);
  expect(measured.outputTokens).toBe(CALLS[1]!.usage.output);
  expect(measured.components.reduce((sum, part) => sum + part.tokens, 0)).toBe(measured.totalTokens);
  expect(measured.notRecorded).toEqual([]);
  const kinds = new Set(measured.components.map((part) => part.kind));
  for (const kind of ["user", "tool_call", "tool_result", "tool_definition"]) {
    expect(kinds.has(kind as never)).toBe(true);
  }
  expect(measured.components.find((part) => part.kind === "tool_call")?.name).toBe("current_time");
  expect(measured.byKind.toolDefinitions).toBeGreaterThan(0);
  expect(measured.byServer.reduce((sum, row) => sum + row.tokens, 0)).toBe(measured.byKind.toolDefinitions);
});

test("context now, the turn's calls and the totals are one record: the meter's number is the last call's input, the totals are the calls' sum", async () => {
  const host = await open();
  const sessionId = await withTurn(host);
  const measured = await host.measureContext({ caller: ann, sessionId });
  const { items: turns } = await host.listTurns({ caller: ann, sessionId });
  const { items: calls } = await host.turnCalls({ caller: ann, sessionId, turnId: turns[0]!.id });
  const answered = calls.filter((call) => call.usage.purpose === "turn");
  expect(answered.map((call) => call.usage.inputTokens)).toEqual([900, 1200]);
  expect(measured.totalTokens).toBe(answered.at(-1)!.usage.inputTokens);
  const used = await host.sessionUsage({ caller: ann, sessionId });
  const report = (await host.usageReport({ caller: ann })).rows[0]!;
  expect(used.tokens).toBe(calls.reduce((sum, call) => sum + call.usage.inputTokens + call.usage.outputTokens, 0));
  expect([report.inputTokens, report.outputTokens]).toEqual([used.inputTokens, used.outputTokens]);
  expect(used.inputTokens + used.outputTokens).toBe(used.tokens);
  expect(used.unpricedTurns).toBe(1);
});

test("a session with no stored composition is measured from its messages, and says what it could not see", async () => {
  const host = await open();
  const sessionId = await withTurn(host);
  await host.withEnv(async (env) => {
    for (const turn of await env.uow.turns.onTimeline((await host.listTurns({ caller: ann, sessionId })).timeline.id)) {
      for (const call of await env.uow.usage.callsOfTurns([turn.id])) {
        await env.uow.usage.remove(turn.id, call.messageId);
      }
    }
    await env.uow.commit();
  });
  const measured = await host.measureContext({ caller: ann, sessionId });
  expect(measured.source).toBe("transcript");
  expect(measured.turnId).toBeNull();
  expect(measured.notRecorded).toEqual(["system", "skill", "tool_definition"]);
  expect(measured.components.map((part) => part.kind)).not.toContain("tool_definition");
  expect(measured.components.find((part) => part.kind === "assistant")?.tokens).toBeGreaterThan(0);
  expect(measured.totalTokens).toBe(measured.components.reduce((sum, part) => sum + part.tokens, 0));
});

test.each([
  { name: "a caller who may not view the session", caller: bob, code: "session_not_found" },
  { name: "a timeline that is not the session's", caller: ann, timeline: "tl_other", code: "timeline_not_found" },
])("$name is refused with $code", async ({ caller, timeline, code }) => {
  const host = await open();
  await expect(host.measureContext({ caller, sessionId: await withTurn(host), timelineId: timeline })).rejects.toMatchObject({ code });
});
