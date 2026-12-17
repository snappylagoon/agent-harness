import { describe, expect, test } from "bun:test";

import { createLocalClient } from "@agent-harness/client-sdk/index";

// The collection helper only calls the generated pluginData functions: the test reads back the method and the wire params of each call.

type Note = { title: string; done_at: string | null };
const rec = { id: "r1", version: 1, data: { title: "a", done_at: null }, created_at: null, updated_at: null, scope_kind: "user", scope_id: "u1" };

const run = async (answer: (method: string, params: Record<string, unknown>) => unknown, act: (notes: ReturnType<ReturnType<typeof createLocalClient>["pluginData"]["collection"]>) => Promise<unknown>) => {
  const seen: { method: string; params: Record<string, unknown> }[] = [];
  const sdk = createLocalClient(async ({ method, params }) => { seen.push({ method, params }); return answer(method, params); });
  const result = await act(sdk.pluginData.collection<Note>("notes", "note"));
  return { seen, result };
};

describe("sdk.pluginData.collection", () => {
  test.each([
    { name: "get", act: (c: any) => c.get("r1"), method: "plugin_data.get", params: { plugin: "notes", collection: "note", id: "r1" }, answer: rec },
    { name: "list sends the filter as JSON", act: (c: any) => c.list({ filter: { field: "a", op: "eq", value: 1 }, limit: 5 }), method: "plugin_data.list", params: { plugin: "notes", collection: "note", limit: 5, filter: "{\"field\":\"a\",\"op\":\"eq\",\"value\":1}" }, answer: { items: [], next_cursor: null } },
    { name: "create keeps the data keys", act: (c: any) => c.create({ title: "a", done_at: null }), method: "plugin_data.create", params: { plugin: "notes", collection: "note", data: { title: "a", done_at: null } }, answer: rec },
    { name: "update names the version", act: (c: any) => c.update("r1", { title: "b" }, { version: 1 }), method: "plugin_data.update", params: { plugin: "notes", collection: "note", id: "r1", data: { title: "b" }, version: 1 }, answer: rec },
    { name: "delete", act: (c: any) => c.delete("r1"), method: "plugin_data.delete", params: { plugin: "notes", collection: "note", id: "r1" }, answer: { deleted: true } },
    { name: "batch", act: (c: any) => c.batch([{ op: "delete", id: "r1" }]), method: "plugin_data.batch", params: { plugin: "notes", collection: "note", ops: [{ op: "delete", id: "r1" }] }, answer: { results: [{ deleted: true }] } },
  ])("$name", async ({ act, method, params, answer }) => {
    const { seen } = await run(() => answer, act);
    expect(seen).toEqual([{ method, params }]);
  });

  test("all() follows the cursor until there is none", async () => {
    const pages = [{ items: [rec], next_cursor: "c1" }, { items: [{ ...rec, id: "r2" }], next_cursor: null }];
    const { seen, result } = await run(() => pages.shift(), async (c) => { const ids: string[] = []; for await (const r of c.all({ limit: 1 })) { ids.push(r.id); } return ids; });
    expect(result).toEqual(["r1", "r2"]);
    expect(seen.map((s) => s.params.after)).toEqual([undefined, "c1"]);
  });

  // The file and search routes: the raw body and the Content-Type go beside the params, a Range makes a 206.
  test.each([
    { name: "putFile", act: (c: any) => c.putFile("r1", "photo", new Uint8Array([1, 2]), { name: "a.png", mediaType: "image/png" }), method: "plugin_data.files.put", params: { plugin: "notes", collection: "note", id: "r1", field: "photo", name: "a.png" }, answer: { name: "a.png" } },
    { name: "getFile with a range", act: async (c: any) => { const d = await c.getFile("r1", "photo", { range: "bytes=0-0" }); return [d.status, [...(await d.bytes())]]; }, method: "plugin_data.files.get", params: { plugin: "notes", collection: "note", id: "r1", field: "photo" }, answer: { body: new Uint8Array([1]), status: 206 }, result: [206, [1]] },
    { name: "deleteFile", act: (c: any) => c.deleteFile("r1", "photo"), method: "plugin_data.files.delete", params: { plugin: "notes", collection: "note", id: "r1", field: "photo" }, answer: { deleted: true } },
    { name: "search", act: (c: any) => c.search({ mode: "text", text: "fox", limit: 3 }), method: "plugin_data.vector_search", params: { plugin: "notes", collection: "note", mode: "text", text: "fox", limit: 3 }, answer: { items: [] } },
  ])("$name", async ({ act, method, params, answer, result }) => {
    const out = await run(() => answer, act);
    expect(out.seen).toEqual([{ method, params }]);
    if (result !== undefined) {
      expect(out.result).toEqual(result);
    }
  });
});
