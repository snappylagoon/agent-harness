import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { quietChat } from "./QuietChat";
import { FILES } from "../support/FileTools";

// The session layer of the settings ladder (docs/CONFIGURATION.md): a session inherits its type's settings and overrides some.

const ann = AiCallerSchema.parse({ id: "ann" });
const root = AiCallerSchema.parse({ id: "root" });
const dirs: string[] = [];
const hosts: IHost[] = [];

/** `root` and the quiet-chat helper are operators; everyone else is owner-only. */
const policy: IAccessPolicy = (() => {
  const owner = new OwnerOnly();
  return {
    canView: (c, s) => owner.canView(c, s),
    canRun: (c, s) => owner.canRun(c, s),
    canAdmin: (c, s) => owner.canAdmin(c, s),
    canSearchMemory: () => true,
    canSearchHistory: () => true,
    canReadFull: () => true,
    canConfigureTypes: (c) => c.id === "root" || c.id === "quiet-chat",
    visibility: (c) => owner.visibility(c),
  };
})();

/** A host on the seeded `chat` type whose scripted model asks for `current_time` 12 times, then answers. */
async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-sessionsettings-"));
  dirs.push(dir);
  const replies = [...Array.from({ length: 12 }, () => ({ tools: [{ name: "current_time", input: {} }] })), "done"];
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies, cycle: true } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [...FILES] } },
    ] as never,
    agent: { model: "fake:scripted" },
    access: policy,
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

const refusedWith = async (work: Promise<unknown>): Promise<{ code?: string }> =>
  await work.then(
    () => ({}),
    (error: { code?: string }) => error,
  );

const typeSettings = (host: IHost, config: object) => host.updateSessionTypeSettings({ caller: root, code: "chat", config: config as never });
const sessionOf = async (host: IHost) => (await host.createSession({ caller: ann })).session.id;
const set = (host: IHost, sessionId: string, config: object, more: object = {}) =>
  host.updateSessionSettings({ caller: ann, sessionId, config: config as never, ...more });

async function runTurn(host: IHost, sessionId: string): Promise<{ state: string; tools: number; settings: Record<string, unknown>; version: unknown; assistant: string | undefined }> {
  const out = await host.startTurn({ caller: ann, sessionId, message: "go" });
  const stop = Date.now() + 20_000;
  while (Date.now() < stop) {
    const got = await host.getTurn({ caller: ann, sessionId, turnId: out.turn!.id });
    if (!["pending", "running"].includes(got.turn.state)) {
      const tools = got.messages.filter((stored) => JSON.stringify(stored.message).includes("\"tool_result\"")).length;
      const assistant = got.messages.filter((stored) => stored.message.role.value === "assistant").at(-1)?.id;
      return { state: got.turn.state, tools, settings: (got.turn.snapshot["settings"] ?? {}) as Record<string, unknown>, version: got.turn.snapshot["session_settings_version"], assistant };
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("STALE: the turn did not end");
}

describe("a session inherits its type's settings and overrides some", () => {
  test("with no layer of its own it runs with the type's, and says where each value comes from", async () => {
    const host = await open();
    await typeSettings(host, { agent: { budget: { maxSteps: 5 } } });
    const view = (await host.getSessionSettings({ caller: ann, sessionId: await sessionOf(host) }));
    expect([view.version, view.config]).toEqual([0, {}]);
    expect((view.effective as { agent: { budget: { maxSteps: number } } }).agent.budget.maxSteps).toBe(5);
    expect(view.sources["agent.budget.maxSteps"]).toBe("type");
    expect(view.sources["agent.budget.maxSeconds"]).toBe("code");
  });

  test("a session's value beats its type's, a reset returns to the type's, and another session of the type is untouched", async () => {
    const host = await open();
    await typeSettings(host, { agent: { budget: { maxSteps: 5 } } });
    const [first, other] = [await sessionOf(host), await sessionOf(host)];
    const written = await set(host, first, { agent: { budget: { maxSteps: 30 } } });
    expect([written.changed, written.settings.version, written.settings.sources["agent.budget.maxSteps"]]).toEqual([true, 1, "session"]);
    expect((written.settings.inherited as { agent: { budget: { maxSteps: number } } }).agent.budget.maxSteps).toBe(5);
    expect((await host.getSessionSettings({ caller: ann, sessionId: other })).sources["agent.budget.maxSteps"]).toBe("type");
    const reset = await host.updateSessionSettings({ caller: ann, sessionId: first, unset: ["agent.budget.maxSteps"] });
    expect([reset.settings.version, reset.settings.config, reset.settings.sources["agent.budget.maxSteps"]]).toEqual([2, {}, "type"]);
  });

  test("a session raising or removing the step limit its type sets runs a longer loop; a reset goes back to the type's", async () => {
    const host = await open();
    await typeSettings(host, { agent: { budget: { maxSteps: 5 } } });
    const sessionId = await sessionOf(host);
    expect(await runTurn(host, sessionId)).toMatchObject({ state: "exhausted", tools: 5 });
    await set(host, sessionId, { agent: { budget: { maxSteps: 20 } } });
    // the scripted model goes on where it stopped: 5 of its 12 tool calls were used, so this turn makes the other 7
    expect(await runTurn(host, sessionId)).toMatchObject({ state: "final_answer", tools: 7 });
    await set(host, sessionId, { agent: { budget: { maxSteps: null } } });
    expect((await host.getSessionSettings({ caller: ann, sessionId })).effective).toMatchObject({ agent: { budget: { maxSteps: null } } });
    expect(await runTurn(host, sessionId)).toMatchObject({ state: "final_answer", tools: 12 });
    await host.updateSessionSettings({ caller: ann, sessionId, replace: true });
    expect(await runTurn(host, sessionId)).toMatchObject({ state: "exhausted", tools: 5 });
  }, 30_000);

  test("a turn runs with the session's model knobs, and says which version of the layer it ran with", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await set(host, sessionId, { agent: { generation: { text: { temperature: 0.2 } } }, operations: { title: { enabled: false } } });
    const ran = await runTurn(host, sessionId);
    expect(ran.version).toBe(1);
    expect((await host.getTurn({ caller: ann, sessionId, turnId: (await host.listTurns({ caller: ann, sessionId })).items[0]!.id })).turn.snapshot["session_settings_version"]).toBe(1);
  });
});

describe("a session may not widen what its type allows, unless the caller is an operator", () => {
  const type = { agent: { approvals: { autoApprove: "read" }, permissions: { mode: "manual" }, tools: { enabled: ["current_time", "read_file"] } }, limits: { maxTurns: 10 } };

  // [what the session asks for, refused for a plain caller]
  const asked: [string, object, boolean][] = [
    ["a higher auto-approve level", { agent: { approvals: { autoApprove: "write" } } }, true],
    ["the same auto-approve level", { agent: { approvals: { autoApprove: "read" } } }, false],
    ["a stricter mode", { agent: { permissions: { mode: "manual", deny: ["bash"] } } }, false],
    ["a looser permission mode", { agent: { permissions: { mode: "auto" } } }, true],
    ["a tool the type does not enable", { agent: { tools: { enabled: ["current_time", "bash"] } } }, true],
    ["fewer tools than the type", { agent: { tools: { enabled: ["current_time"] } } }, false],
    ["more turns than the type", { limits: { maxTurns: 50 } }, true],
    ["fewer turns than the type", { limits: { maxTurns: 3 } }, false],
    ["more steps (the budget is free)", { agent: { budget: { maxSteps: 40, maxSeconds: 900 } } }, false],
    ["a model, titles and wait (free)", { agent: { generation: { text: { temperature: 0.1 } }, wait: { suspend: true } }, operations: { title: { enabled: true } } }, false],
  ];

  test.each(asked)("%s", async (_name, config, refused) => {
    const host = await open();
    await typeSettings(host, type);
    const sessionId = await sessionOf(host);
    const out = await refusedWith(set(host, sessionId, config));
    expect(out.code).toBe(refused ? "session_settings_forbidden" : undefined);
    expect((await host.getSessionSettings({ caller: ann, sessionId })).version).toBe(refused ? 0 : 1);
  });

  test("an operator may widen it", async () => {
    const host = await open();
    await typeSettings(host, type);
    const sessionId = (await host.createSession({ caller: root })).session.id;
    const wider = await host.updateSessionSettings({ caller: root, sessionId, config: { agent: { approvals: { autoApprove: "write" } } } as never });
    expect([wider.changed, wider.settings.canWiden]).toEqual([true, true]);
    // and a plain caller keeps what the operator set when it changes something else
    expect((await host.getSessionSettings({ caller: root, sessionId })).sources["agent.approvals.autoApprove"]).toBe("session");
  });
});

describe("writing a session's settings", () => {
  test("a stale expected_version is refused, and a write that changes nothing writes no version", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await set(host, sessionId, { agent: { budget: { maxSteps: 7 } } }, { expectedVersion: 0 });
    expect((await refusedWith(set(host, sessionId, { agent: { budget: { maxSteps: 8 } } }, { expectedVersion: 0 }))).code).toBe("settings_version_conflict");
    const same = await set(host, sessionId, { agent: { budget: { maxSteps: 7 } } }, { expectedVersion: 1 });
    expect([same.changed, same.settings.version]).toEqual([false, 1]);
  });

  test("explain lists the session layer with the type's and the code's, and says which applied", async () => {
    const host = await open();
    await typeSettings(host, { agent: { budget: { maxSteps: 5 } } });
    const sessionId = await sessionOf(host);
    await set(host, sessionId, { agent: { budget: { maxSteps: 9 } } });
    const explained = await host.explain("agent.budget.maxSteps", { sessionId, caller: ann });
    expect(explained.layer).toBe("session");
    expect(explained.offered.map((row) => [row.layer, row.value, row.applied])).toEqual([["code", null, false], ["type", 5, false], ["session", 9, true]]);
    expect((await refusedWith(host.explain("agent.budget.maxSteps", { sessionId, caller: { id: "bob" } as never }))).code).toBe("session_not_found");
  });

  test("a branch into a new session copies the settings layer; the two then go their own ways", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await set(host, sessionId, { agent: { budget: { maxSteps: 20 } } });
    const ran = await runTurn(host, sessionId);
    expect(ran.state).toBe("final_answer");
    const branched = await host.branchFromMessage({ caller: ann, sessionId, messageId: ran.assistant! });
    const copy = await host.getSessionSettings({ caller: ann, sessionId: branched.session.id });
    expect([copy.version, copy.config]).toEqual([1, { agent: { budget: { maxSteps: 20 } } }]);
    await host.updateSessionSettings({ caller: ann, sessionId: branched.session.id, unset: ["agent"] });
    expect((await host.getSessionSettings({ caller: ann, sessionId })).version).toBe(1);
  });
});
