import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { AiErrorCode } from "@agent-harness/core";
import { dataOf } from "@agent-harness/plugin-data";
import type { PluginScope } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";

// ctx.data over a real libSQL file (docs/PLUGIN_DATA.md, "In-process API"): the collection handle, in one pass.

const dir = mkdtempSync(join(tmpdir(), "plugin-data-"));
const hosts: IHost[] = [];
afterAll(async () => {
  await Promise.all(hosts.map((host) => host.dispose()));
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

const manifest = (extra: Record<string, unknown> = {}) => ({
  name: "note",
  scopes: ["user", "project"],
  schema_version: 1,
  schema: { type: "object", required: ["title"], properties: { title: { type: "string" }, n: { type: "integer" } } },
  fields: { title: { type: "text", index: true }, n: { type: "int" } },
  ...extra,
});

async function open(options: Record<string, unknown> = {}) {
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/${hosts.length}.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options },
    ] as never,
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  return dataOf(host.kernel.root as unknown as Context);
}

const code = async (work: Promise<unknown>): Promise<string | undefined> => {
  try {
    await work;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

const user: PluginScope = { kind: "user", id: "u1" };
const project: PluginScope = { kind: "project", id: "p1" };

describe("a plugin collection", () => {
  test("create, update, stale version, quota, cross-scope read and the table tier", async () => {
    const data = await open();
    const notes = await data.collection("notes", manifest({ limits: { max_rows: 3 } }));

    const a = await notes.create({ title: "one" }, { scope: user, id: "a" });
    expect(a.version).toBe(1);
    const b = await notes.update("a", { title: "two" }, { scope: user, expectedVersion: 1 });
    expect(b).toMatchObject({ version: 2, data: { title: "two" } });
    expect(await code(notes.update("a", { title: "x" }, { scope: user, expectedVersion: 1 }))).toBe(AiErrorCode.VersionConflict);
    expect(await code(notes.create({ title: 5 }, { scope: user }))).toBe(AiErrorCode.InvalidInput);
    expect(await code(notes.create({ title: "x" }, { scope: { kind: "session", id: "s" } }))).toBe(AiErrorCode.InvalidInput);

    await notes.create({ title: "from project" }, { scope: project, id: "a" });
    expect((await notes.get("a", [user, project]))?.data).toEqual({ title: "from project" });
    expect((await notes.get("a", [project, user]))?.data).toEqual({ title: "two" });
    const page = await notes.list({ scopes: [user, project], filter: { field: "title", op: "eq", value: "two" } });
    expect(page.rows).toHaveLength(0);
    expect(await notes.count([user, project])).toBe(1);

    await notes.create({ title: "third" }, { scope: user, id: "c" });
    expect(await code(notes.create({ title: "fourth" }, { scope: user, id: "d" }))).toBe(AiErrorCode.PluginDataQuota);
    expect(await code(notes.batch([{ op: "delete", scope: user, id: "c" }, { op: "update", scope: user, id: "zz", data: { title: "x" } }]))).toBe(AiErrorCode.VersionConflict);
    expect(await notes.get("c", [user])).not.toBeNull();

    expect(await code(data.collection("notes", manifest({ name: "grid", tier: "table" })))).toBe(AiErrorCode.InvalidInput);
    expect(await code(data.collection("notes", manifest({ schema: { type: "object" } })))).toBe(AiErrorCode.ChecksumMismatch);
    expect(await data.purge("notes", "note")).toBeGreaterThan(0);
  });
});
