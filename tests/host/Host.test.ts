import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLoop } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { UnknownSettingError, createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { Runner } from "@agent-harness/host/Runner";
import type { IFileStore } from "@agent-harness/sessions/FileStores";
import { createSession } from "@agent-harness/sessions/services/Sessions";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { startTurn } from "@agent-harness/sessions/services/SessionTurns";

const caller = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(options: HostOptions = {}, extra: Record<string, unknown>[] = []): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "claude", module: "@agent-harness/plugin-harnesses/ClaudeCode" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ...extra,
    ] as never,
    agent: { model: "fake:scripted" },
    ...options,
  });
  hosts.push(host);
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

describe("the host", () => {
  test("its env follows the seams: the clock, the harnesses a plugin mounts, the embedding, and a fresh store has its session types", async () => {
    const host = await open({ embedding: { model: "fake:embed" } });
    const env = await host.env();
    expect(env.clock.now().toISOString()).toBe("2031-05-06T07:08:09.000Z");
    expect(env.harnesses.has("claude_code")).toBe(true);
    expect(env.searchEmbedding?.model).toBe("fake:embed");
    expect(env.memory?.embedding?.model).toBe("fake:embed");
    expect(env.worker).toBe(host.worker);
    const created = await host.withEnv((inside) => createSession(inside, { caller, agentRef: "agent", sessionType: "chat" }));
    expect(created.session.sessionType).toBe("chat");
    expect(await host.withEnv(async (inside) => (await inside.uow.sessions.get(created.session.id))?.id)).toBe(created.session.id);
  });

  test.each([
    ["a type with an entry", { sessionAgents: { default: "general", types: { chat: "helper" } } }, "chat", "helper"],
    ["a type with none takes the default", { sessionAgents: { default: "general", types: { chat: "helper" } } }, "operation", "general"],
    ["no configuration takes agent", {}, "chat", "agent"],
  ])("createSession without an agent ref: %s", async (_name, options, sessionType, expected) => {
    const host = await open(options);
    expect((await host.createSession({ caller, sessionType })).session.agentRef).toBe(expected);
  });

  test("createSession keeps an agent ref it is given", async () => {
    const host = await open({ sessionAgents: { default: "general" } });
    expect((await host.createSession({ caller, agentRef: "mine" })).session.agentRef).toBe("mine");
  });

  test("the embedding is set in one place: a plugins row and the host option together are refused", async () => {
    const row = { id: "embedding", module: "@agent-harness/plugin-seams/Embedding", options: { model: "none" } };
    await expect(open({ embedding: { model: "fake:embed" } }, [row])).rejects.toThrow("set it in one place");
  });

  test("a loop that throws is reported and keeps going, and stop returns when the tick is done", async () => {
    const events: string[] = [];
    const runner = new Runner((event) => void events.push(event.kind));
    let ticks = 0;
    runner.start({
      name: HostLoop.Turns,
      everySeconds: 0.01,
      tick: async () => {
        ticks += 1;
        if (ticks === 1) {
          throw new Error("boom");
        }
        return ticks;
      },
    });
    await Bun.sleep(120);
    await runner.stop();
    const seen = events.length;
    await Bun.sleep(40);
    expect(events.slice(0, 2)).toEqual(["failed", "ran"]);
    expect(events.length).toBe(seen);
  });

  test("runner: idle ticks back off to the cap, so a 400 ms window sees few ticks", async () => {
    const runner = new Runner(() => undefined);
    let ticks = 0;
    runner.start({ name: HostLoop.Turns, everySeconds: 0.01, idleMaxSeconds: 0.08, isIdle: () => true, tick: async () => void (ticks += 1) });
    await Bun.sleep(400);
    await runner.stop();
    expect(ticks).toBeGreaterThan(3);
    expect(ticks).toBeLessThan(15);
  });

  test("runner: a nudge resets the backoff and runs a tick at once", async () => {
    const runner = new Runner(() => undefined);
    let ticks = 0;
    runner.start({ name: HostLoop.Turns, everySeconds: 5, idleMaxSeconds: 30, isIdle: () => true, tick: async () => void (ticks += 1) });
    runner.nudge(HostLoop.Turns);
    await Bun.sleep(60);
    await runner.stop();
    expect(ticks).toBe(1);
  });

  test("runner: a nudge during a running tick is kept and runs the next tick at once", async () => {
    const runner = new Runner(() => undefined);
    let ticks = 0;
    runner.start({
      name: HostLoop.Turns,
      everySeconds: 5,
      tick: async () => {
        ticks += 1;
        if (ticks === 1) {
          runner.nudge(HostLoop.Turns);
          await Bun.sleep(30);
        }
      },
    });
    runner.nudge(HostLoop.Turns);
    await Bun.sleep(150);
    await runner.stop();
    expect(ticks).toBe(2);
  });

  test("runner: nudges inside minNudgeSeconds make one tick at the window end, a forced nudge skips the window", async () => {
    const runner = new Runner(() => undefined);
    let ticks = 0;
    runner.start({ name: HostLoop.Embedding, everySeconds: 30, minNudgeSeconds: 0.2, tick: async () => void (ticks += 1) });
    runner.nudge(HostLoop.Embedding);
    await Bun.sleep(40);
    expect(ticks).toBe(1);
    for (let one = 0; one < 5; one += 1) runner.nudge(HostLoop.Embedding);
    await Bun.sleep(60);
    expect(ticks).toBe(1);
    await Bun.sleep(250);
    expect(ticks).toBe(2);
    runner.nudge(HostLoop.Embedding, true);
    await Bun.sleep(40);
    expect(ticks).toBe(3);
    await runner.stop();
  });

  test("the turns loop claims a pending turn under the host's worker: one name for the env and for claimedBy", async () => {
    const host = await open({ worker: "w-1", polling: { heartbeatSeconds: 5 }, loops: { turns: { everySeconds: 0.02 }, recovery: false } });
    const { turn } = await host.withEnv(async (env) => {
      const { session } = await createSession(env, { caller, agentRef: "agent", sessionType: "chat" });
      return await startTurn(env, { caller, sessionId: session.id, message: "hello" });
    });
    await host.start();
    let claimedBy: string | null = null;
    for (let tries = 0; tries < 100 && claimedBy === null; tries += 1) {
      await Bun.sleep(50);
      claimedBy = await host.withEnv(async (env) => (await env.uow.turns.get(turn.id))?.claimedBy ?? null);
    }
    expect(claimedBy).toBe("w-1");
    expect((await host.env()).worker).toBe("w-1");
  });

  test("start runs the embedding drain only with an embedding, and recovery needs a heartbeat under its idle time", async () => {
    const none = await open({ polling: { heartbeatSeconds: 5 } });
    await none.start();
    expect(none.describe().loops).toEqual(["recovery"]);
    const some = await open({ embedding: { model: "fake:embed" }, polling: { heartbeatSeconds: 5 } });
    await some.start();
    expect(some.describe().loops).toEqual(["embedding", "recovery"]);
    const quiet = await open({ polling: { heartbeatSeconds: 0 } });
    await expect(quiet.start()).rejects.toThrow("heartbeat");
  });
});

describe("explain", () => {
  test.each([
    ["a code default", "operations.memory.operations.recall.options.max_items", {}, "code", 8],
    ["the type's stored setting", "operations.title.enabled", {}, "type", true],
    ["a key nothing sets", "limits.maxTurns", {}, "unset", undefined],
    ["a call over the type", "agent.generation.text.temperature", { call: { generation: { text: { temperature: 0.2 } } }, sessionType: "evaluation" }, "call", 0.2],
    ["the host's own key", "embedding", {}, "code", "none"],
  ])("%s", async (_name, key, scope, layer, value) => {
    const host = await open();
    const explained = await host.explain(key, scope);
    expect([explained.layer, explained.value]).toEqual([layer, value]);
  });

  test("it lists every layer that offered a value, the last one applied", async () => {
    const host = await open();
    const explained = await host.explain("agent.generation.text.temperature", {
      sessionType: "evaluation",
      call: { generation: { text: { temperature: 0.2 } } },
    });
    expect(explained.offered.map((row) => [row.layer, row.value, row.applied])).toEqual([
      ["type", 0, false],
      ["call", 0.2, true],
    ]);
  });

  test("an operation prompt: the built-in, then the file or inline row over it", async () => {
    const row = { id: "prompts", module: "@agent-harness/plugin-prompts/Directory", options: { prompts: { op_title_generate: { template: "Title it in three words.", plain: true } } } };
    const explained = await (await open({}, [row])).explain("operations.title.prompt");
    expect(explained.offered.map((offer) => offer.layer)).toEqual(["code", "file"]);
    expect(explained.value).toBe("Title it in three words.");
    expect(explained.origin).toContain("plugin row prompts");
  });

  test.each([
    ["a misspelt key", "operations.memory.operations.recall.options.min_relevence", "operations.memory.operations.recall.options.min_relevance"],
    ["a group", "operations.memory.operations.recall", "operations.memory.operations.recall.enabled"],
    ["a misplaced key", "recall.min_relevance", "operations.memory.operations.recall.options.min_relevance"],
  ])("%s is refused with the close keys", async (_name, key, close) => {
    const host = await open();
    const error = await host.explain(key).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UnknownSettingError);
    expect((error as UnknownSettingError).matches).toContain(close);
  });
});

describe("doctor", () => {
  test("it reads the seams, the embedding, the storage and the prompt sources", async () => {
    const report = await (await open({ embedding: { model: "fake:embed" } })).doctor();
    expect(report.seams.find((seam) => seam.key === "embedding")?.provider).toBe("host option");
    expect(report.seams.find((seam) => seam.key === "storage")).toEqual({ key: "storage", provider: "storage", required: true });
    expect(report.embedding).toEqual({ mode: "model", model: "fake:embed", dimensions: null, judge: null });
    expect(report.storage.kind).toBeString();
    expect(report.prompts.every((prompt) => prompt.source === "builtin")).toBe(true);
    expect(report.missing).toEqual([]);
  });

  test.each([
    ["an embedding with no judge model", { embedding: { model: "fake:embed" } }, "judge a model"],
    ["the embedding loop switched off", { embedding: { model: "fake:embed" }, loops: { embedding: false as const } }, "loops.embedding is off"],
    ["no agent", { agent: undefined }, "no_agent_source"],
  ])("it warns of %s", async (_name, options, text) => {
    const report = await (await open(options as HostOptions)).doctor();
    expect(report.warnings.join("\n")).toContain(text);
  });

  test.each([
    ["pi", "@agent-harness/plugin-harnesses/Pi", "the pi CLI harness"],
    ["codex", "@agent-harness/plugin-harnesses/Codex", "the codex CLI harness"],
    ["antigravity", "@agent-harness/plugin-harnesses/Antigravity", "the antigravity ACP harness"],
    ["grok", "@agent-harness/plugin-harnesses/Grok", "the grok ACP harness"],
  ])("a loaded experimental plugin (%s) is a warning line, and a default host has none", async (id, module, what) => {
    expect((await (await open()).doctor()).warnings.join("\n")).not.toContain("experimental");
    const report = await (await open({}, [{ id, module }])).doctor();
    expect(report.warnings.filter((line) => line.includes("experimental"))).toEqual([expect.stringContaining(`plugin \`${id}\` is experimental: ${what}`)]);
  });

  test("the judge is the memory.resolve executor a session type gives, and its absence is the warning", async () => {
    const host = await open({ embedding: { model: "fake:embed" } });
    await host.withEnv((env) =>
      updateSessionTypeSettings(env, {
        caller,
        code: "chat",
        config: SessionConfigSchema.parse({ operations: { memory: { operations: { resolve: { executors: [{ endpoint: "chat", model: "fake:judge" }] } } } } }),
      }),
    );
    const report = await host.doctor();
    expect(report.embedding.judge).toBe("fake:judge");
    expect(report.warnings.join("\n")).not.toContain("judge a model");
  });

  test("a stored prompt setting is named, and no embedding is no warning about a judge", async () => {
    const host = await open();
    await host.withEnv((env) =>
      updateSessionTypeSettings(env, { caller, code: "chat", config: SessionConfigSchema.parse({ operations: { title: { prompt: "Be short." } } }) }),
    );
    const report = await host.doctor();
    expect(report.prompts.find((prompt) => prompt.id === "op_title_generate")?.settingIn).toEqual(["chat"]);
    expect(report.embedding.mode).toBe("none");
    expect(report.warnings.join("\n")).not.toContain("judge");
  });
});

const fakeStore = { kind: "fake", put: async () => ({}) } as unknown as IFileStore;

describe("files", () => {
  test("no store: none in describe, the env and the doctor; the default limits are reported", async () => {
    const host = await open();
    expect(host.describe().files).toBe("none");
    expect(host.describe().seams.files).toBe("default");
    expect((await host.env()).files).toBeNull();
    const report = await host.doctor();
    expect(report.files).toEqual({
      kind: "none",
      limits: { maxBytes: 33_554_432, maxPerSession: 20, allowedTypes: null, ingest: true },
      collectorEverySeconds: null,
      ingest: { extractors: "none", byState: expect.objectContaining({ ready: 0 }), failures: {} },
    });
  });

  test.each([
    ["an instance", fakeStore, "fake"],
    ["a row's options", { kind: "memory" as const }, "memory"],
  ])("%s mounts the seam, and env.files is read live", async (_name, files, kind) => {
    const host = await open({ files });
    expect(host.describe().files).toBe(kind);
    expect(host.describe().seams.files).toBe("host-files");
    const env = await host.env();
    expect(env.files?.kind).toBe(kind);
    await host.kernel.unmount("host-files");
    expect(env.files).toBeNull();
    expect((await host.doctor()).files.kind).toBe("none");
  });

  test("the store is set in one place: a plugins row and the host option together are refused", async () => {
    const row = { id: "files", module: "@agent-harness/plugin-seams/Files", options: { kind: "memory" } };
    await expect(open({ files: fakeStore }, [row])).rejects.toThrow("set it in one place");
  });

  test("the doctor names the s3 credential variables that are empty, and makes no call", async () => {
    const files = { kind: "s3" as const, bucket: "b", accessKeyIdEnv: "FILES_TEST_EMPTY_KEY", secretAccessKeyEnv: "FILES_TEST_EMPTY_SECRET" };
    const report = await (await open({ files })).doctor();
    expect(report.files.kind).toBe("s3");
    expect(report.warnings.join("\n")).toContain("FILES_TEST_EMPTY_KEY, FILES_TEST_EMPTY_SECRET");
  });

  test.each([
    ["the code default", "files.max_bytes", {}, "code", 33_554_432],
    ["the camelCase spelling", "files.maxPerSession", {}, "code", 20],
    ["a call narrowing the default", "files.max_bytes", { call: { files: { maxBytes: 100 } } }, "call", 100],
    ["a call asking for more is not applied", "files.max_bytes", { call: { files: { maxBytes: 99_999_999_999 } } }, "code", 33_554_432],
  ])("explain: %s", async (_name, key, scope, layer, value) => {
    const explained = await (await open()).explain(key, scope);
    expect([explained.layer, explained.value]).toEqual([layer, value]);
    expect(explained.offered.map((row) => row.layer)[0]).toBe("code");
  });
});
