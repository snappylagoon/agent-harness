import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { dataOf } from "@agent-harness/plugin-data";
import type { PluginCollection } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";

// `host.pluginDataSubscribe` (docs/PLUGIN_DATA.md, "Public API"): the change events of a collection, replayed from a cursor then live.
// One table per rule; the service and the events themselves are in tests/plugin-data.

const dir = mkdtempSync(join(tmpdir(), "pd-subscribe-"));
const ANN = AiCallerSchema.parse({ id: "ann" });
const BOB = AiCallerSchema.parse({ id: "bob" });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let host: IHost;
let notes: PluginCollection;
const scope = { kind: "user", id: "ann" };

beforeAll(async () => {
  host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/s.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: { apiAllow: ["notes/note"] } },
    ] as never,
    loops: { recovery: false },
  } as never);
  notes = await dataOf(host.kernel.root as unknown as Context).collection("notes", {
    name: "note",
    scopes: ["user"],
    schema_version: 1,
    schema: { type: "object", properties: { title: { type: "string" } } },
    fields: { title: { type: "text" } },
    api: "read",
  });
}, 60_000);
afterAll(async () => {
  await host.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

type Options = { readonly caller?: typeof ANN; readonly scopeId?: string; readonly ops?: string[]; readonly include?: "ids" | "full"; readonly filter?: unknown; readonly after?: number };
/** The first `count` items of a subscription (it stays open for live events), then stop it. */
async function take(count: number, options: Options = {}) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10_000);
  const out: { cursor: string; event: Record<string, unknown> }[] = [];
  try {
    for await (const item of host.pluginDataSubscribe({ caller: options.caller ?? ANN, plugin: "notes", collection: "note", scopeKind: "user", scopeId: options.scopeId ?? "ann", signal: abort.signal, ...options })) {
      out.push(item as never);
      if (out.length >= count) {
        break;
      }
    }
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
  return out;
}

describe("plugin_data subscribe", () => {
  let first = 0;
  test("replay from a cursor: ops filter, ids against full, record filter", async () => {
    await notes.create({ title: "one" }, { scope, id: "a" });
    await notes.update("a", { title: "two" }, { scope, merge: true });
    await notes.delete("a", { scope });
    first = (await notes.events({ afterSeq: 0 })).events[0]!.seq;
    const table: readonly [string, Options, string[]][] = [
      ["all ops", { after: first - 1 }, ["create", "update", "delete"]],
      ["after the first", { after: first }, ["update", "delete"]],
      ["ops filter", { after: first - 1, ops: ["delete"] }, ["delete"]],
      ["record filter on the data", { after: first - 1, include: "full", filter: { field: "title", op: "eq", value: "two" } }, ["update"]],
    ];
    for (const [name, options, expected] of table) {
      const got = await take(expected.length, options);
      expect({ name, ops: got.map((item) => item.event["op"]) }).toEqual({ name, ops: expected });
    }
    const [ids] = await take(1, { after: first - 1 });
    const [full] = await take(1, { after: first - 1, include: "full" });
    expect([ids!.event["after"], ids!.event["before"], full!.event["after"]]).toEqual([null, null, { title: "one" }]);
    expect(ids!.cursor).toBe(String(first));
  });

  test("without a cursor it is live from the head", async () => {
    const live = take(1);
    await sleep(300);
    await notes.create({ title: "live" }, { scope, id: "b" });
    expect((await live).map((item) => [item.event["op"], item.event["record_id"]])).toEqual([["create", "b"]]);
  });

  test("a caller who may not read the scope is refused before the first item", async () => {
    await expect(take(1, { caller: BOB })).rejects.toMatchObject({ code: AiErrorCode.ForbiddenScope });
  });

  test("a cursor older than the log keeps is one gap marker, then the events that remain", async () => {
    const old = (await notes.events({ afterSeq: 0 })).events.at(-1)!.seq;
    await notes.create({ title: "x" }, { scope, id: "g1" });
    await notes.create({ title: "y" }, { scope, id: "g2" });
    await sleep(200);
    await notes.create({ title: "z" }, { scope, id: "g3" });
    await host.withEnv(async (env) => {
      await env.uow.pluginData.pruneEvents(new Date(Date.now() + 7 * 86_400_000 - 100));
      await env.uow.commit();
    });
    const got = await take(2, { after: old });
    expect(got.map((item) => item.event["kind"] ?? item.event["op"])).toEqual(["gap", "create"]);
  });
});
