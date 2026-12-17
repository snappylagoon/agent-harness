import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { dataOf } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";

import { Frames, bearer, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// The plugin_data.* methods over a real server: one table of operations run on REST and on a WebSocket with identical results, and the
// collections the API keeps closed. The rules of the service are in tests/plugin-data.

const P = `${HARNESS_PREFIX}/plugin-data`;
const slash = (dir: string): string => dir.replaceAll("\\", "/");
const manifest = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  scopes: ["user"],
  schema_version: 1,
  schema: { type: "object", required: ["title"], properties: { title: { type: "string" } } },
  fields: { title: { type: "text", index: true } },
  ...extra,
});

const temp = mkdtempSync(join(tmpdir(), "api-pd-"));
let running: Running;
beforeAll(async () => {
  const dir = join(temp, "data");
  running = await startServer({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash(dir)}.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Inline" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hi"], cycle: true } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: { apiAllow: ["notes/rest", "notes/socket", "notes/ro", "notes/unasked", "notes/doc", "notes/docro", "notes/vec"] } },
    ] as never,
  });
  const data = dataOf(running.host.kernel.root as unknown as Context);
  const fileRule = { max_size: 5, mime_types: ["text/*"] };
  const withFile = (name: string, api: string) => manifest(name, { api, fields: { title: { type: "text" }, att: { type: "file" } }, file: fileRule });
  await data.collection("notes", withFile("doc", "read_write"));
  await data.collection("notes", withFile("docro", "read"));
  await data.collection("notes", manifest("vec", { api: "read_write", fields: { title: { type: "text" }, vec: { type: "vector" } }, vector: { field: "vec", from: "title", model: "m1", dimension: 4, metric: "cosine" } }));
  for (const [name, api] of [["rest", "read_write"], ["socket", "read_write"], ["ro", "read"], ["unasked", "none"], ["unallowed", "read_write"]] as const) {
    await data.collection("notes", manifest(name, { api }));
  }
}, 60_000);
afterAll(async () => {
  await cleanup();
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds is a temp file: left for it
  }
});

type Step = { readonly name: string; readonly method: string; readonly params: Record<string, unknown>; readonly verb: string; readonly path: string; readonly body?: unknown; readonly status: number; readonly code?: string };
const at = (id = ""): string => `/records${id === "" ? "" : `/${id}`}`;
const steps: readonly Step[] = [
  { name: "create keeps the plugin's own key spelling", method: "plugin_data.create", params: { id: "r1", data: { title: "one", someKey: 1 } }, verb: "POST", path: at(), body: { id: "r1", data: { title: "one", someKey: 1 } }, status: 201 },
  { name: "get", method: "plugin_data.get", params: { id: "r1" }, verb: "GET", path: at("r1"), status: 200 },
  { name: "list", method: "plugin_data.list", params: {}, verb: "GET", path: at(), status: 200 },
  { name: "query by a filter", method: "plugin_data.query", params: { filter: { field: "title", op: "eq", value: "one" } }, verb: "POST", path: `${at()}/query`, body: { filter: { field: "title", op: "eq", value: "one" } }, status: 200 },
  { name: "update at the version read", method: "plugin_data.update", params: { id: "r1", data: { title: "two" }, version: 1 }, verb: "PATCH", path: at("r1"), body: { data: { title: "two" }, version: 1 }, status: 200 },
  { name: "update at a stale version", method: "plugin_data.update", params: { id: "r1", data: { title: "x" }, version: 1 }, verb: "PATCH", path: at("r1"), body: { data: { title: "x" }, version: 1 }, status: 409, code: "version_conflict" },
  { name: "a record that breaks the schema", method: "plugin_data.create", params: { data: { title: 5 } }, verb: "POST", path: at(), body: { data: { title: 5 } }, status: 422, code: "invalid_input" },
  { name: "batch: create and delete in one transaction", method: "plugin_data.batch", params: { ops: [{ op: "create", id: "r2", data: { title: "b" } }, { op: "delete", id: "r1" }] }, verb: "POST", path: `${at()}/batch`, body: { ops: [{ op: "create", id: "r2", data: { title: "b" } }, { op: "delete", id: "r1" }] }, status: 200 },
  { name: "delete", method: "plugin_data.delete", params: { id: "r2" }, verb: "DELETE", path: at("r2"), status: 200 },
  { name: "a deleted record is not found", method: "plugin_data.get", params: { id: "r1" }, verb: "GET", path: at("r1"), status: 404, code: "plugin_data_not_found" },
];

/** What two runs must agree on: the status or code, and the body without the clock and the collection's own name. */
const strip = (value: any): unknown => JSON.parse(JSON.stringify(value, (key, member) => (key === "created_at" || key === "updated_at" ? null : member)));

describe("plugin_data over REST and WebSocket", () => {
  test("the same table of operations gives the same results on both", async () => {
    const frames = await Frames.open(running.url);
    await frames.hello("agha_ann_secret");
    const rest: unknown[] = [];
    const socket: unknown[] = [];
    for (const [index, step] of steps.entries()) {
      const over = await call(running, step.verb, `${P}/notes/rest${step.path}`, step.body === undefined ? {} : { body: step.body });
      expect({ step: step.name, status: over.status, code: over.json.error?.code }).toEqual({ step: step.name, status: step.status, code: step.code });
      rest.push(strip(over.json.data ?? over.json.error?.code));
      frames.send({ id: index, method: step.method, params: { plugin: "notes", collection: "socket", ...step.params } });
      const frame = await frames.next();
      expect({ step: step.name, code: frame.error?.code }).toEqual({ step: step.name, code: step.code });
      socket.push(strip(frame.result ?? frame.error?.code));
    }
    expect(socket).toEqual(rest);
    expect(rest[0]).toMatchObject({ id: "r1", version: 1, data: { title: "one", someKey: 1 }, scope_kind: "user", scope_id: "ann" });
    frames.socket.close();
  });
});

describe("the collections the API keeps closed", () => {
  test("only an opened and allowed collection is listed, and the others look like they do not exist", async () => {
    const listed = (await call(running, "GET", P)).json.data.items.map((one: { name: string }) => one.name).sort();
    expect(listed).toEqual(["doc", "docro", "ro", "rest", "socket", "vec"].sort());
    for (const name of ["unasked", "unallowed", "missing"]) {
      const schema = await call(running, "GET", `${P}/notes/${name}/schema`);
      expect({ name, status: schema.status, code: schema.json.error.code }).toEqual({ name, status: 404, code: "plugin_data_not_found" });
    }
    expect((await call(running, "GET", `${P}/notes/ro/schema`)).json.data).toMatchObject({ name: "ro", api: "read" });
  });

  test("a read-only collection refuses a write, and a token without the scope is refused", async () => {
    const write = await call(running, "POST", `${P}/notes/ro/records`, { body: { data: { title: "x" } } });
    expect({ status: write.status, code: write.json.error.code }).toEqual({ status: 403, code: "forbidden_scope" });
    const reader = await call(running, "POST", `${P}/notes/rest/records`, { token: "agha_reader_secret", body: { data: { title: "x" } } });
    expect({ status: reader.status, code: reader.json.error.code }).toEqual({ status: 403, code: "forbidden_scope" });
  });
});

// Files and vector search: one table, one behaviour per row (the rules of the service are in tests/plugin-data).
const file = (verb: string, path: string, options: { body?: string; type?: string; range?: string } = {}) =>
  fetch(`${running.url}${P}/notes/${path}`, {
    method: verb,
    headers: { ...bearer("agha_ann_secret"), ...(options.type === undefined ? {} : { "Content-Type": options.type }), ...(options.range === undefined ? {} : { Range: options.range }) },
    ...(options.body === undefined ? {} : { body: options.body }),
  });
const FILE = "doc/records/d1/files/att";

describe("plugin files and vector search over REST", () => {
  test("a record gets a file, serves it whole and in part, and drops it", async () => {
    await call(running, "POST", `${P}/notes/doc/records`, { body: { id: "d1", data: { title: "t" } } });
    const rows: readonly { name: string; run: () => Promise<Response>; status: number; body?: string; header?: [string, string]; code?: string }[] = [
      { name: "put", run: () => file("PUT", `${FILE}?name=a.txt`, { body: "hello", type: "text/plain" }), status: 201 },
      { name: "get", run: () => file("GET", FILE), status: 200, body: "hello" },
      { name: "range", run: () => file("GET", FILE, { range: "bytes=1-3" }), status: 206, body: "ell", header: ["content-range", "bytes 1-3/5"] },
      { name: "too large", run: () => file("PUT", FILE, { body: "hello!", type: "text/plain" }), status: 413, code: "file_too_large" },
      { name: "wrong media type", run: () => file("PUT", FILE, { body: "hi", type: "image/png" }), status: 415, code: "file_unsupported" },
      { name: "read-only collection", run: () => file("PUT", "docro/records/d1/files/att", { body: "hi", type: "text/plain" }), status: 403, code: "forbidden_scope" },
      { name: "delete", run: () => file("DELETE", FILE), status: 200 },
      { name: "gone", run: () => file("GET", FILE), status: 404, code: "plugin_data_not_found" },
    ];
    for (const row of rows) {
      const response = await row.run();
      const text = await response.text();
      expect({ name: row.name, status: response.status, code: row.code === undefined ? undefined : JSON.parse(text).error.code }).toEqual({ name: row.name, status: row.status, code: row.code });
      if (row.body !== undefined) {
        expect({ name: row.name, text }).toEqual({ name: row.name, text: row.body });
      }
      if (row.header !== undefined) {
        expect(response.headers.get(row.header[0])).toBe(row.header[1]);
      }
    }
  });

  test("a text search finds the closest record first; a mode without its input is refused", async () => {
    for (const [id, title] of [["v1", "apple pie"], ["v2", "banana split"]]) {
      await call(running, "POST", `${P}/notes/vec/records`, { body: { id, data: { title } } });
    }
    const hit = await call(running, "POST", `${P}/notes/vec/records/search`, { body: { mode: "text", text: "banana" } });
    expect(hit.json.data.items.map((one: { id: string }) => one.id)[0]).toBe("v2");
    expect(hit.json.data.items[0].record).toMatchObject({ id: "v2", data: { title: "banana split" } });
    for (const body of [{ mode: "text" }, { mode: "vector" }, { mode: "bogus", text: "x" }]) {
      const bad = await call(running, "POST", `${P}/notes/vec/records/search`, { body });
      expect({ body, status: bad.status }).toEqual({ body, status: 400 });
    }
  });
});

describe("plugin_data reactions over REST", () => {
  const wake = { ops: ["create"], action: { kind: "agent_wake", session_id: "ses_1", template: "Summarize {{record.id}}", tools: ["bash"], access: "write" } };
  let id = "";
  test.each([
    ["create an agent_wake binds the tools and echoes the approval", "POST", "", wake, 201, undefined],
    ["list", "GET", "", undefined, 200, undefined],
    ["get", "GET", "/{id}", undefined, 200, undefined],
    ["an unknown id", "GET", "/rx_missing", undefined, 404, "reaction_not_found"],
    ["a bad action", "POST", "", { ops: ["create"], action: { kind: "agent_wake", session_id: "ses_1" } }, 400, "invalid_params"],
    ["delete", "DELETE", "/{id}", undefined, 200, undefined],
    ["a deleted one is gone", "GET", "/{id}", undefined, 404, "reaction_not_found"],
  ] as const)("%s", async (_name, verb, tail, body, status, code) => {
    const over = await call(running, verb, `${P}/notes/rest/reactions${tail.replace("{id}", id)}`, body === undefined ? {} : { body });
    expect({ status: over.status, code: over.json.error?.code }).toEqual({ status, code });
    if (verb === "POST" && status === 201) {
      id = over.json.data.reaction.id;
      expect(over.json.data.approval).toEqual({ session_id: "ses_1", tools: ["bash"], access: "write", asks_permission: false });
      expect(over.json.data.reaction.action).toMatchObject({ kind: "agent_wake", session_id: "ses_1" });
    }
    if (verb === "GET" && status === 200 && tail === "") expect(over.json.data.reactions.map((one: { id: string }) => one.id)).toEqual([id]);
  });
});

describe("the ETag and If-Match of a record", () => {
  const rec = `${P}/notes/rest/records/e1`;
  test.each([
    ["GET answers the version as the ETag", "GET", {}, undefined, 200, '"1"', undefined],
    ["PATCH at the If-Match version", "PATCH", { "If-Match": '"1"' }, { data: { title: "two" } }, 200, '"2"', undefined],
    ["PATCH at a stale If-Match", "PATCH", { "If-Match": '"1"' }, { data: { title: "three" } }, 409, null, "version_conflict"],
    ["PATCH with the body version still works", "PATCH", {}, { data: { title: "four" }, version: 2 }, 200, '"3"', undefined],
    ["If-Match and the body version differ", "PATCH", { "If-Match": '"3"' }, { data: { title: "five" }, version: 2 }, 400, null, "invalid_params"],
  ] as const)("%s", async (_name, verb, headers, body, status, etag, code) => {
    if ((await call(running, "GET", rec)).status === 404) await call(running, "POST", `${P}/notes/rest/records`, { body: { id: "e1", data: { title: "one" } } });
    const over = await call(running, verb, rec, { headers, ...(body === undefined ? {} : { body }) });
    expect({ status: over.status, etag: over.response.headers.get("etag"), code: over.json.error?.code }).toEqual({ status, etag, code });
  });
});
