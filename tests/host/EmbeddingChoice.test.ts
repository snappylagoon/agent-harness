import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { EMBEDDING_MAX_DIMENSIONS, EmbeddingChangeState, EmbeddingSetStatus } from "@agent-harness/protocol/EmbeddingChange";

const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a libSQL file can stay locked on Windows; the temporary folder is left to the OS
    }
  }
});

async function open(dir?: string, extra: { fake?: Record<string, unknown>; notes?: boolean } = {}): Promise<{ host: IHost; dir: string }> {
  const folder = dir ?? mkdtempSync(join(tmpdir(), "embed-choice-"));
  if (dir === undefined) dirs.push(folder);
  const slash = folder.replaceAll("\\", "/");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/host.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Inline" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { embedModel: "embed", narrowEmbedModel: "narrow", ...extra.fake } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ...(extra.notes === true
        ? [
            { id: "data", module: "@agent-harness/plugin-data/Data" },
            { id: "notes-data", module: "@agent-harness/plugin-notes-data/Notes", options: { model: "fake:embed", dimension: 1024 } },
          ]
        : []),
    ] as never,
    agent: { model: "fake:scripted" },
    pluginOverrides: join(folder, "plugin-overrides.json"),
    polling: { heartbeatSeconds: 0 },
    loops: { recovery: false, embedding: false, files: false },
  });
  hosts.push(host);
  return { host, dir: folder };
}

describe("embedding.get", () => {
  test("a fresh host has no model, no progress and an idle change", async () => {
    const { host } = await open();
    expect(await host.embeddingState()).toEqual({
      model: "none",
      dimensions: null,
      chosen: false,
      maxDimensions: EMBEDDING_MAX_DIMENSIONS,
      change: { state: EmbeddingChangeState.Idle, reason: null },
      progress: null,
    });
  });
});

describe("embedding.set", () => {
  test("an address the embeddings catalogue lacks is refused, and so is a chat model", async () => {
    const { host } = await open();
    for (const model of ["fake:missing", "fake:scripted"]) {
      await expect(host.setEmbedding({ model, confirm: true })).rejects.toMatchObject({ code: AiErrorCode.UnknownEmbeddingModel });
    }
    expect((await host.embeddingState()).model).toBe("none");
  });

  test("a dimension above the index limit is refused before anything is stored", async () => {
    const { host, dir } = await open();
    await expect(host.setEmbedding({ model: "fake:embed", dimensions: EMBEDDING_MAX_DIMENSIONS + 1, confirm: true })).rejects.toMatchObject({ code: AiErrorCode.EmbeddingDimensionsTooLarge });
    expect(() => readFileSync(join(dir, "embedding-choice.json"), "utf8")).toThrow();
    expect((await host.embeddingState()).change.state).toBe(EmbeddingChangeState.Idle);
  });

  test("a model without confirm stores nothing and asks for confirmation", async () => {
    const { host, dir } = await open();
    const result = await host.setEmbedding({ model: "fake:embed", confirm: false });
    expect(result).toMatchObject({ status: EmbeddingSetStatus.NeedsConfirm, queued: 0, embedding: { model: "none", chosen: false } });
    expect(() => readFileSync(join(dir, "embedding-choice.json"), "utf8")).toThrow();
    expect(host.embedding()).toBeNull();
  });

  test("a confirmed model learns its dimensions from a probe, applies at once and publishes embedding.changed", async () => {
    const { host } = await open();
    const bus = await host.bus();
    const before = await bus.head();
    const result = await host.setEmbedding({ model: "fake:embed", confirm: true });
    expect(result).toMatchObject({ status: EmbeddingSetStatus.Applied, embedding: { model: "fake:embed", dimensions: 1024, chosen: true, change: { state: EmbeddingChangeState.Applied } } });
    expect(host.embedding()).toMatchObject({ model: "fake:embed", dimensions: 1024 });
    const events = await bus.read([EventType.EmbeddingChanged], before, 10);
    expect(events.events.map((event) => event.data)).toEqual([expect.objectContaining({ model: "fake:embed", dimensions: 1024, state: EmbeddingChangeState.Applied, tenant: "default" })]);
  });

  test("given dimensions skip the probe", async () => {
    const { host } = await open(undefined, { fake: { replies: ["x"] } });
    const result = await host.setEmbedding({ model: "fake:narrow", dimensions: 256, confirm: true });
    expect(result.embedding).toMatchObject({ model: "fake:narrow", dimensions: 256 });
  });

  test("the same model again is unchanged; none needs no confirm and re-embeds nothing", async () => {
    const { host } = await open();
    await host.setEmbedding({ model: "fake:embed", confirm: true });
    expect(await host.setEmbedding({ model: "fake:embed", confirm: false })).toMatchObject({ status: EmbeddingSetStatus.Unchanged });
    expect(await host.setEmbedding({ model: "none", confirm: false })).toMatchObject({ status: EmbeddingSetStatus.Applied, queued: 0, embedding: { model: "none", chosen: true } });
    expect(host.embedding()).toBeNull();
  });

  test("a failed probe leaves the old choice, marks the change failed and can be retried", async () => {
    const { host, dir } = await open(undefined, { fake: { embedModel: "embed" } });
    const service = host.client as unknown as { embed: (...args: unknown[]) => unknown };
    const real = service.embed.bind(service);
    service.embed = () => Promise.resolve({ kind: "transport", code: "fake_down", message: "the fake embedding model is down", retryable: true, partial: null });
    await expect(host.setEmbedding({ model: "fake:embed", confirm: true })).rejects.toMatchObject({ code: AiErrorCode.EmbeddingProbeFailed });
    expect(await host.embeddingState()).toMatchObject({ model: "none", chosen: false, change: { state: EmbeddingChangeState.Failed } });
    expect(() => readFileSync(join(dir, "embedding-choice.json"), "utf8")).toThrow();
    service.embed = real;
    expect(await host.setEmbedding({ model: "fake:embed", confirm: true })).toMatchObject({ status: EmbeddingSetStatus.Applied });
  });

  test("after a confirmed change the progress counts the queue for the new model", async () => {
    const { host } = await open();
    const result = await host.setEmbedding({ model: "fake:embed", confirm: true });
    expect(result.queued).toBe(0);
    expect(result.embedding.progress).toEqual({ pending: 0, givenUp: 0, embedded: 0, total: 0 });
  });
});

describe("a restart keeps the choice", () => {
  test("the persisted model overrides the host default before the first call", async () => {
    const first = await open();
    await first.host.setEmbedding({ model: "fake:narrow", dimensions: 256, confirm: true });
    await first.host.dispose();
    hosts.pop();
    expect(JSON.parse(readFileSync(join(first.dir, "embedding-choice.json"), "utf8"))).toMatchObject({ model: "fake:narrow", dimensions: 256 });
    const second = await open(first.dir);
    expect(second.host.embedding()).toMatchObject({ model: "fake:narrow", dimensions: 256 });
    expect(await second.host.embeddingState()).toMatchObject({ chosen: true });
  });

  test("a damaged file is ignored", async () => {
    const dir = mkdtempSync(join(tmpdir(), "embed-choice-"));
    dirs.push(dir);
    writeFileSync(join(dir, "embedding-choice.json"), "{ not json");
    expect((await open(dir)).host.embedding()).toBeNull();
  });
});

describe("notes-data follows the host-wide model", () => {
  test("the plugin row is re-declared with the chosen model and dimensions", async () => {
    const { host } = await open(undefined, { notes: true });
    await host.setEmbedding({ model: "fake:narrow", dimensions: 256, confirm: true });
    expect(host.kernel.snapshot().plugins.find((row) => row.id === "notes-data")).toMatchObject({ status: "active" });
    const service = host.kernel.root.get("embedding") as unknown as { embeddingFor(model?: string, dimensions?: number): unknown };
    expect(service.embeddingFor("fake:embed", 1024)).toMatchObject({ model: "fake:narrow" });
  });
});
