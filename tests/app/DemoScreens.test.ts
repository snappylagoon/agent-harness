import { describe, expect, test } from "bun:test";

import { isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { extractUnits } from "@agent-harness/app/demo/Files";

// The demo world of screens 4 to 9 through the real client with `validate: true`: every answer is checked against the protocol schema, so the
// demo cannot drift from the contract. One behaviour per test.

const world = (options: { operator?: boolean } = {}) => createDemoBackend({ validate: true, ...options }).client;

const code = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "no error";
  } catch (error) {
    return isAgentError(error) ? error.code : String(error);
  }
};

/** Run a turn to its end and return its id. */
async function say(client: AgentClient, sessionId: string, text: string): Promise<string> {
  const started = await client.turns.start({ sessionId, message: text });
  const turnId = started.turn!.id;
  for await (const _event of client.turns.follow({ sessionId, turnId })) {
    void _event;
  }
  return turnId;
}

const until = async (check: () => Promise<boolean>): Promise<void> => {
  for (let tries = 0; tries < 100; tries += 1) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("did not settle");
};

describe("files", () => {
  test("an attached file is read: pending, then ready, with units to read", async () => {
    const client = world();
    const { session } = await client.sessions.create({});
    const file = await client.files.attach({ sessionId: session.id, name: "notes.txt" }, "alpha\n\nbeta\n\ngamma", { contentType: "text/plain" });
    expect(file.ingestState).toBe("pending");
    await until(async () => (await client.files.get({ fileId: file.id })).ingestState === "ready");
    const read = await client.files.units.read({ fileId: file.id });
    expect(read.units.map((unit) => unit.text)).toEqual(["alpha", "beta", "gamma"]);
    expect(read.file.unitCount).toBe(3);
    expect((await client.files.list({ sessionId: session.id })).items).toHaveLength(1);
  });

  test.each([
    ["a name with broken fails", "broken.txt", "text/plain", "failed"],
    ["an image is not supported", "photo.png", "image/png", "unsupported"],
  ])("%s", async (_name, name, type, state) => {
    const client = world();
    const { session } = await client.sessions.create({});
    const file = await client.files.attach({ sessionId: session.id, name }, "x", { contentType: type });
    await until(async () => (await client.files.get({ fileId: file.id })).ingestState === state);
  });

  test("a deleted file is gone; an unknown one is file_not_found", async () => {
    const client = world();
    const { session } = await client.sessions.create({});
    const file = await client.files.attach({ sessionId: session.id, name: "a.txt" }, "a", { contentType: "text/plain" });
    await client.files.delete({ fileId: file.id });
    expect(await code(client.files.get({ fileId: file.id }))).toBe("file_not_found");
    expect(await client.files.list({ sessionId: session.id })).toMatchObject({ items: [] });
  });

  test.each([
    ["form feeds end a page", "report.pdf", "application/pdf", "one\fTwo\fthree", ["page", "Page 2"]],
    ["a deck gives slides", "deck.pptx", "application/vnd.ms-powerpoint", "a\n\nb", ["slide", "Slide 2"]],
    ["a sheet", "t.csv", "text/csv", "a,b\n\nc,d", ["sheet", "Sheet 2"]],
    ["plain text is cut in sections", "n.txt", "text/plain", "a\n\nb", ["section", "Section 2"]],
  ])("units: %s", (_name, name, type, text, [kind, label]) => {
    const units = extractUnits(name, type, text);
    expect(units[1]).toMatchObject({ kind, label });
  });
});

describe("history search", () => {
  async function seeded() {
    const client = world();
    const { session } = await client.sessions.create({ title: "Pets" });
    await say(client, session.id, "tell me about cats");
    const file = await client.files.attach({ sessionId: session.id, name: "zoo.txt" }, "lions\fgiraffes live in the savanna", { contentType: "text/plain" });
    await until(async () => (await client.files.get({ fileId: file.id })).ingestState === "ready");
    return { client, session, file };
  }

  test.each([
    ["hybrid", { mode: "hybrid", query: "cats" }, true],
    ["semantic", { mode: "semantic", query: "catsup" }, true],
    ["keyword", { mode: "keyword", query: "cats" }, false],
    ["grep", { mode: "grep", pattern: "^tell.*cats$" }, false],
    ["glob", { mode: "glob", glob: "sessions/*/turns/1/first" }, false],
  ] as const)("%s finds the turn", async (mode, params, semantic) => {
    const { client } = await seeded();
    const result = await client.history.search(params);
    expect(result.mode).toBe(mode);
    expect(result.semantic).toBe(semantic);
    expect(result.hits.some((hit) => hit.kind === "edge" && hit.edge === "first")).toBe(true);
  });

  test("a file hit names the file and the page, and sources narrow the search", async () => {
    const { client, file } = await seeded();
    const result = await client.history.search({ mode: "keyword", query: "savanna", sources: ["file_units"] });
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({ kind: "file_unit", fileId: file.id, unitIndex: 1, fileName: "zoo.txt", unitLabel: "Page 2" });
  });

  test.each([
    ["a pattern that is not a regex", { mode: "grep", pattern: "(" }, "bad_pattern"],
    ["a query with no words", { mode: "keyword", query: "  " }, "invalid_input"],
  ] as const)("%s is refused", async (_name, params, want) => {
    const { client } = await seeded();
    expect(await code(client.history.search(params))).toBe(want);
  });
});

describe("memory", () => {
  test("a message that says remember leaves a fact; search finds it", async () => {
    const client = world();
    const { session } = await client.sessions.create({});
    await say(client, session.id, "remember: I take my coffee black");
    const facts = await client.memory.facts.list({ sessionId: session.id });
    expect(facts.items).toMatchObject([{ statement: "I take my coffee black", origin: "extracted" }]);
    const found = await client.memory.search({ mode: "keyword", text: "coffee" });
    expect(found.hits.map((hit) => hit.memory.id)).toEqual([facts.items[0]!.id]);
  });

  test("edit replaces the fact and keeps the old one as history; remove reinstates it", async () => {
    const client = world();
    const { session } = await client.sessions.create({});
    await say(client, session.id, "hello");
    const added = (await client.memory.facts.add({ sessionId: session.id, kind: "fact", statement: "v1" })).memory;
    const edited = await client.memory.facts.edit({ memoryId: added.id, statement: "v2" });
    expect(edited.replaced).toBe(added.id);
    expect((await client.memory.facts.list({ sessionId: session.id })).items.map((fact) => fact.statement)).toEqual(["v2"]);
    expect((await client.memory.facts.history({ memoryId: edited.memory.id })).history.map((fact) => fact.statement)).toEqual(["v1"]);
    expect(await code(client.memory.facts.edit({ memoryId: added.id, statement: "late" }))).toBe("memory_superseded");
    const removed = await client.memory.facts.remove({ sessionId: session.id, memoryId: edited.memory.id });
    expect(removed).toMatchObject({ removedIds: [edited.memory.id], reinstatedIds: [added.id] });
    expect((await client.memory.facts.list({ sessionId: session.id })).items.map((fact) => fact.statement)).toEqual(["v1"]);
  });

  test.each([
    ["a kind that is not a label name", { kind: "not a kind!", statement: "x" }, "memory_kind_not_allowed"],
  ])("add: %s", async (_name, fact, want) => {
    const client = world();
    const { session } = await client.sessions.create({});
    await say(client, session.id, "hello");
    expect(await code(client.memory.facts.add({ sessionId: session.id, ...fact }))).toBe(want);
  });
});

describe("tree, cost, usage", () => {
  test("a message that says delegate starts a sub-agent, listed as a child with its summary and cost", async () => {
    const client = world();
    const { session } = await client.sessions.create({ title: "Lead" });
    await say(client, session.id, "please delegate this");
    const children = await client.sessions.children({ sessionId: session.id });
    expect(children.items).toMatchObject([{ parentSessionId: session.id, agentRef: "researcher" }]);
    expect((await client.sessions.usage({ sessionId: session.id })).turns).toBe(1);
  });

  test("a swarm fans out to sub-agents in every state, with turns and cost, and a grandchild", async () => {
    const client = world();
    const { session } = await client.sessions.create({ title: "Lead" });
    await say(client, session.id, "delegate a swarm");
    const settled = ["final_answer", "awaiting_approval", "running", "failed"];
    for (let look = 0; look < 100 && (await client.sessions.children({ sessionId: session.id })).items.map((child) => child.turnState).join() !== settled.join(); look += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const { items } = await client.sessions.children({ sessionId: session.id });
    expect(items.map((child) => [child.agentRef, child.turnCount, child.pendingApprovals, child.childCount, child.costUsd])).toEqual([
      ["researcher", 1, 0, 0, "0.0004"],
      ["writer", 1, 1, 0, null],
      ["analyst", 1, 0, 1, null],
      ["fetcher", 1, 0, 0, "0.0004"],
    ]);
    expect((await client.sessions.children({ sessionId: items[2]!.id })).items).toMatchObject([{ agentRef: "verifier", turnState: "final_answer" }]);
  });

  test("context now is the last call's input, its components add up to it and cost what the call's input cost; the turn's calls are its usage", async () => {
    const client = world();
    const { session } = await client.sessions.create({ labels: { model: "demo:fast" } });
    const first = await say(client, session.id, "one");
    await say(client, session.id, "two");
    const measured = await client.sessions.context.measure({ sessionId: session.id });
    expect([measured.source, measured.reported, measured.totalTokens]).toEqual(["last_request", true, 120]);
    expect(measured.components.reduce((sum, part) => sum + part.tokens, 0)).toBe(measured.totalTokens);
    expect(measured.components.reduce((sum, part) => sum + Number(part.costUsd), Number(measured.outputCostUsd)).toFixed(6)).toBe("0.000400");
    const { items } = await client.turns.calls({ sessionId: session.id, turnId: first });
    expect(items).toMatchObject([{ inputTokens: 120, outputTokens: 40, costUsd: "0.0004", context: { requestTokens: 120 } }]);
  });

  test("a demo session has a working folder: a made-up Windows path that exists once it has a turn", async () => {
    const client = world();
    const { session } = await client.sessions.create({});
    const folder = String.raw`C:\Demo\Agent Harness` + "\\" + session.id;
    expect(await client.sessions.workspace.get({ sessionId: session.id })).toEqual({ path: folder, exists: false });
    await say(client, session.id, "one");
    expect((await client.sessions.workspace.get({ sessionId: session.id })).exists).toBe(true);
  });

  test("session usage and the report agree on the cost of the turns that ended", async () => {
    const client = world();
    const { session } = await client.sessions.create({ labels: { model: "demo:fast" } });
    await say(client, session.id, "one");
    await say(client, session.id, "two");
    expect(await client.sessions.usage({ sessionId: session.id })).toEqual({ turns: 2, tokens: 320, inputTokens: 240, outputTokens: 80, cacheReadTokens: 80, cacheWriteTokens: 80, costUsd: "0.0008", unpricedTurns: 0 });
    expect((await client.usage.report({})).rows).toMatchObject([{ key: null, turns: 2, inputTokens: 240, outputTokens: 80, costUsd: "0.0008" }]);
    expect((await client.usage.report({ groupBy: "label", labelKey: "model" })).rows).toMatchObject([{ key: "demo:fast", turns: 2 }]);
    expect((await client.usage.report({ groupBy: "agent" })).rows).toMatchObject([{ key: "default" }]);
  });

  test("a summary appears once the conversation has two turns", async () => {
    const client = world();
    const { session } = await client.sessions.create({});
    await say(client, session.id, "one");
    expect((await client.sessions.summaries.list({ sessionId: session.id })).items).toEqual([]);
    await say(client, session.id, "two");
    expect((await client.sessions.summaries.list({ sessionId: session.id })).items[0]).toMatchObject({ turnsCovered: 2 });
  });

  test("models carry prices", async () => {
    const offering = (await world().models.list({})).items[0]!;
    expect(offering.pricing).toMatchObject({ prompt: "0.000001", completion: "0.000005" });
  });
});

describe("config and session types", () => {
  test.each([
    ["a default", "agent.budget.maxOutputTokens", "type", 2048],
    ["a value from the file", "agent.budget.maxSteps", "file", 20],
    ["a code default", "memory.autoRecord", "code", true],
  ])("explain: %s", async (_name, key, layer, value) => {
    const explained = await world().config.explain({ key });
    expect(explained).toMatchObject({ key, layer, value });
    expect(explained.offered.filter((entry) => entry.applied)).toHaveLength(1);
  });

  test("a call overrides every other layer; an unknown key is refused", async () => {
    const client = world();
    expect(await client.config.explain({ key: "agent.budget.maxSteps", call: { agent: { budget: { maxSteps: 3 } } } })).toMatchObject({ layer: "call", value: 3 });
    expect(await code(client.config.explain({ key: "no.such.key" }))).toBe("unknown_setting");
  });

  test("settings are versioned: a write bumps the version, a stale one is refused", async () => {
    const client = world();
    const first = await client.sessionTypes.settings.update({ code: "chat", config: { agent: { budget: { maxSteps: 5 } } }, expectedVersion: 1 });
    expect(first).toMatchObject({ changed: true, settings: { version: 2 } });
    expect(await client.sessionTypes.settings.update({ code: "chat", config: { agent: { budget: { maxSteps: 5 } } } })).toMatchObject({ changed: false });
    expect(await code(client.sessionTypes.settings.update({ code: "chat", config: {}, expectedVersion: 1 }))).toBe("settings_version_conflict");
    expect((await client.sessionTypes.settings.versions({ code: "chat" })).items.map((entry) => entry.version)).toEqual([2, 1]);
  });

  test("without operator rights the host report and settings writes are refused, and describe hides the seams", async () => {
    const client = world({ operator: false });
    expect(await code(client.config.doctor({}))).toBe("token_scope_forbidden");
    expect(await code(client.sessionTypes.settings.update({ code: "chat", config: {} }))).toBe("token_scope_forbidden");
    expect((await client.config.describe({})).seams).toBeUndefined();
    expect((await world().config.describe({})).seams).toBeDefined();
  });
});

describe("traces", () => {
  test("a turn has a span, lines in order, and an explanation with the plugin that served each step", async () => {
    const client = world();
    const { session } = await client.sessions.create({});
    const turnId = await say(client, session.id, "use the tool please");
    const spans = await client.traces.turn.get({ sessionId: session.id, turnId });
    expect(spans.spans[0]).toMatchObject({ complete: true });
    const lines: { e: { kind: string; seq: number } }[] = [];
    for await (const line of client.traces.turn.read({ sessionId: session.id, turnId })) {
      lines.push(line as never);
    }
    expect(lines.map((line) => line.e.seq)).toEqual(lines.map((_line, index) => index + 1));
    expect(lines.some((line) => line.e.kind === "model.generated")).toBe(true);
    const built = await client.traces.session.build({ sessionId: session.id });
    expect(built.nodes.map((node) => node.kind)).toEqual(expect.arrayContaining(["session", "turn", "model_request", "tool_call", "tool_result", "model_response"]));
    expect(built.nodes.every((node) => node.provenance.length > 0)).toBe(true);
    expect(await code(client.traces.turn.get({ sessionId: session.id, turnId: "nope" }))).toBe("turn_not_found");
  });
});
