import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AiCaller } from "@agent-harness/core/Caller";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly, createVisibility } from "@agent-harness/sessions/Access";
import type { Visibility } from "@agent-harness/sessions/Access";
import { newSessionTypeSettings } from "@agent-harness/sessions/records";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const root = AiCallerSchema.parse({ id: "root" });

/** The default policy, with `root` seeing every session of the tenant (a tenant administrator). */
class WithAdmin extends OwnerOnly {
  override visibility(caller: AiCaller): Visibility {
    return caller.id === "root" ? createVisibility({ everything: true, tenant: "default" }) : super.visibility(caller);
  }
}

const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-memory-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    access: new WithAdmin(),
  });
  hosts.push(host);
  return host;
}

/** A host whose chat sessions keep their facts for their owner (`owner` visibility), with one session of ann's and one fact in it. */
async function withFact(): Promise<{ host: IHost; sessionId: string; memoryId: string }> {
  const host = await open();
  const latest = await host.withEnv((env) => env.uow.sessionTypes.latestSettings("chat"));
  await host.withEnv((env) =>
    env.uow.sessionTypes.addSettings(
      newSessionTypeSettings({ sessionType: "chat", version: (latest?.version ?? 0) + 1, config: { operations: { memory: { options: { visibility: "owner" } } } } as never }),
    ),
  );
  const { session } = await host.createSession({ caller: ann });
  await host.generate({ caller: ann, sessionId: session.id, message: "hi" });
  const { memory } = await host.addMemory({ caller: ann, sessionId: session.id, kind: "preference", statement: "Ann keeps pelicans" });
  return { host, sessionId: session.id, memoryId: memory.id };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a temp file the OS still holds: left for it
    }
  }
});

describe("searchMemory takes the fields of a MemoryQuery", () => {
  const cases: [string, Record<string, unknown>, number][] = [
    ["keywords", { keywords: ["pelicans"] }, 1],
    ["keywords that match nothing", { keywords: ["walrus"] }, 0],
    ["a kind that is not the fact's", { text: "pelicans", kinds: ["decision"] }, 0],
    ["a tag the fact lacks", { text: "pelicans", tags: ["repo:x"] }, 0],
    ["a scope of another owner", { text: "pelicans", scope: { ownerIds: ["bob"] } }, 0],
    ["a min relevance of 0", { text: "pelicans", minRelevance: 0 }, 1],
  ];
  test.each(cases)("%s", async (_name, query, hits) => {
    const { host } = await withFact();
    expect((await host.searchMemory({ caller: ann, ...query })).hits).toHaveLength(hits);
  });

  test("another caller finds nothing; a bad limit is invalid_input", async () => {
    const { host } = await withFact();
    expect((await host.searchMemory({ caller: bob, text: "pelicans" })).hits).toEqual([]);
    await expect(host.searchMemory({ caller: ann, text: "pelicans", limit: 0 })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("a session's facts", () => {
  test("list, get, read and import; another caller sees none of it", async () => {
    const { host, sessionId, memoryId } = await withFact();
    expect((await host.listMemory({ caller: ann, sessionId })).items.map((fact) => fact.id)).toEqual([memoryId]);
    expect((await host.getMemory({ caller: ann, memoryId })).memory.id).toBe(memoryId);
    expect((await host.readMemory({ caller: ann, memoryId })).fact.id).toBe(memoryId);
    const item = { externalKey: "k1", kind: "preference", statement: "Ann keeps owls" };
    const first = await host.importMemories({ caller: ann, sessionId, items: [item] });
    const again = await host.importMemories({ caller: ann, sessionId, items: [item] });
    expect([first.items[0]?.[2], again.items[0]?.[2], again.items[0]?.[1].id]).toEqual([true, false, first.items[0]?.[1].id]);
    await expect(host.getMemory({ caller: bob, memoryId })).rejects.toMatchObject({ code: expect.stringMatching(/not_found/) });
    await expect(host.readMemory({ caller: bob, memoryId })).rejects.toMatchObject({ code: "memory_not_found" });
    await expect(host.listMemory({ caller: bob, sessionId })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("edit supersedes, members is refused before resolution, remove takes the fact; another caller may not", async () => {
    const { host, sessionId, memoryId } = await withFact();
    await expect(host.editMemory({ caller: bob, memoryId, statement: "x" })).rejects.toBeDefined();
    await expect(host.editMemory({ caller: ann, memoryId })).rejects.toMatchObject({ code: "nothing_to_edit" });
    const edited = await host.editMemory({ caller: ann, memoryId, statement: "Ann keeps owls" });
    expect(edited.replaced).toBe(memoryId);
    await expect(host.editMemory({ caller: ann, memoryId, statement: "again" })).rejects.toMatchObject({ code: "memory_superseded" });
    await expect(host.memoryMembers({ caller: ann, memoryId: edited.memory.id })).rejects.toMatchObject({ code: "not_resolved" });
    await expect(host.removeMemory({ caller: bob, sessionId, memoryId: edited.memory.id })).rejects.toBeDefined();
    expect((await host.removeMemory({ caller: ann, sessionId, memoryId: edited.memory.id })).removed).toBe(true);
    await expect(host.getMemory({ caller: ann, memoryId: edited.memory.id })).rejects.toMatchObject({ code: "memory_not_found" });
  });
});

describe("the tenant-admin group", () => {
  test("a caller who does not administer the tenant is refused every method", async () => {
    const { host } = await withFact();
    const calls: [string, () => Promise<unknown>][] = [
      ["listTombstones", () => host.listTombstones({ caller: ann })],
      ["memoryEmbeddingStatus", () => host.memoryEmbeddingStatus({ caller: ann })],
      ["exportMemories", () => host.exportMemories({ caller: ann })],
      ["tagMemories", () => host.tagMemories({ caller: ann, tags: {} })],
    ];
    for (const [name, call] of calls) {
      await expect(call(), name).rejects.toMatchObject({ code: "memory_admin_forbidden" });
    }
  });

  test("a tenant administrator exports, tags, reads the status and lists tombstones; lifting an unknown one is not found", async () => {
    const { host, sessionId, memoryId } = await withFact();
    expect((await host.exportMemories({ caller: root })).items.map((item) => item.memory.id)).toEqual([memoryId]);
    expect(await host.tagMemories({ caller: root, tags: { [sessionId]: ["team:a"] } })).toEqual({ sessions: 1, memories: 1 });
    expect((await host.getMemory({ caller: ann, memoryId })).memory.tags).toEqual(["team:a"]);
    expect((await host.memoryEmbeddingStatus({ caller: root })).kinds).toHaveProperty("memory_fact");
    expect((await host.listTombstones({ caller: root })).items).toEqual([]);
    await expect(host.liftTombstone({ caller: root, tombstoneId: "nope" })).rejects.toMatchObject({ code: "tombstone_not_found" });
  });
});
