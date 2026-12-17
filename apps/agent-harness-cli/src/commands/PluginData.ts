import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { bytesLabel, orNone, renderPairs, renderTable, inline } from "../Format";
import { readJsonInput } from "../Input";
import { mediaTypeOf } from "./Files";

// The data plugins keep, through the public API (docs/PLUGIN_DATA.md, "Public API"). The group is `plugin-data`; the wire says `plugin_data`.

type Json = Record<string, unknown>;
type CollectionRow = { plugin: string; name: string; tier: string; scopes: readonly string[]; schemaVersion: number; api: string };
type RecordRow = { id: string; version: number; data: Json; createdAt: string | null; updatedAt: string | null; scopeKind: string; scopeId: string };

const SCOPE_FLAGS = [
  flag("scope-kind", "string", "One of the collection's scopes (user, project, session, global)", { value: "<kind>" }),
  flag("scope-id", "string", "Which user, project or session", { value: "<id>" }),
];

const scopeOf = (ctx: Context): Json => {
  const kind = ctx.flags.string("scope-kind");
  const id = ctx.flags.string("scope-id");
  return { ...(kind === undefined ? {} : { scopeKind: kind }), ...(id === undefined ? {} : { scopeId: id }) };
};

const collectionsTable = (items: readonly CollectionRow[]): string =>
  orNone(renderTable(["plugin", "collection", "tier", "scopes", "version", "api"], items.map((c) => [c.plugin, c.name, c.tier, c.scopes.join(","), c.schemaVersion, c.api])), items.length, "collections");

const recordsTable = (items: readonly RecordRow[]): string =>
  orNone(renderTable(["id", "version", "scope", "updated", "data"], items.map((r) => [r.id, r.version, `${r.scopeKind}:${r.scopeId}`, r.updatedAt, inline(r.data, 80)])), items.length, "records");

const recordPairs = (r: RecordRow): string =>
  renderPairs([
    ["id", r.id],
    ["version", r.version],
    ["scope", `${r.scopeKind}:${r.scopeId}`],
    ["created", r.createdAt],
    ["updated", r.updatedAt],
    ["data", inline(r.data, 400)],
  ]);

/** A JSON object from `--data`, or from standard input when the flag is left out. */
async function dataOf(ctx: Context): Promise<Json> {
  const text = ctx.flags.string("data");
  let value: unknown;
  if (text === undefined) {
    value = await readJsonInput(ctx.io, "-");
  } else {
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw new UsageError(`--data is not valid JSON: ${(error as Error).message}`);
    }
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new UsageError("the data is one JSON object");
  }
  return value as Json;
}

const DATA = flag("data", "string", "The record's data as JSON (left out: read from standard input)", { value: "<json>" });

const collections: Command = {
  path: ["plugin-data", "collections"],
  summary: "The collections the public API serves, of every plugin or of one",
  usage: "[plugin]",
  min: 0,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha plugin-data collections notes"],
  async run(ctx) {
    const plugin = ctx.args[0];
    const page = await ctx.client.pluginData.collections(plugin === undefined ? {} : { plugin });
    ctx.print(page, () => collectionsTable(page.items as readonly CollectionRow[]));
  },
};

const schema: Command = {
  path: ["plugin-data", "schema"],
  summary: "The manifest of one collection: scopes, version, JSON Schema and fields",
  usage: "<plugin> <collection>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha plugin-data schema notes note"],
  async run(ctx) {
    const result = await ctx.client.pluginData.schema({ plugin: ctx.args[0]!, collection: ctx.args[1]! });
    ctx.print(result, () => `${collectionsTable([result as CollectionRow])}\n${JSON.stringify(result.schema, null, 2)}`);
  },
};

const list: Command = {
  path: ["plugin-data", "list"],
  summary: "The records of a collection, filtered and ordered, one page",
  usage: "<plugin> <collection>",
  min: 2,
  max: 2,
  client: true,
  flags: [
    ...SCOPE_FLAGS,
    flag("filter", "string", "A structured filter as JSON ({\"field\":\"status\",\"op\":\"eq\",\"value\":\"open\"})", { value: "<json>" }),
    flag("order", "string", "The order as JSON ([{\"field\":\"updated_at\",\"dir\":\"desc\"}])", { value: "<json>" }),
    flag("limit", "number", "The most records of the page (1 to 200)", { value: "<n>" }),
    flag("after", "string", "The cursor of the previous page", { value: "<cursor>" }),
  ],
  examples: ["agha plugin-data list notes note --limit 20", "agha plugin-data list notes note --filter '{\"field\":\"done\",\"op\":\"eq\",\"value\":false}'"],
  async run(ctx) {
    const filter = ctx.flags.string("filter");
    const order = ctx.flags.string("order");
    const limit = ctx.flags.number("limit");
    const after = ctx.flags.string("after");
    const page = await ctx.client.pluginData.list({
      plugin: ctx.args[0]!,
      collection: ctx.args[1]!,
      ...scopeOf(ctx),
      ...(filter === undefined ? {} : { filter }),
      ...(order === undefined ? {} : { order }),
      ...(limit === undefined ? {} : { limit }),
      ...(after === undefined ? {} : { after }),
    });
    ctx.print(page, () => recordsTable(page.items as readonly RecordRow[]));
  },
};

const get: Command = {
  path: ["plugin-data", "get"],
  summary: "One record",
  usage: "<plugin> <collection> <id>",
  min: 3,
  max: 3,
  client: true,
  flags: [...SCOPE_FLAGS],
  examples: ["agha plugin-data get notes note rec_1"],
  async run(ctx) {
    const record = await ctx.client.pluginData.get({ plugin: ctx.args[0]!, collection: ctx.args[1]!, id: ctx.args[2]!, ...scopeOf(ctx) });
    ctx.print(record, () => recordPairs(record as RecordRow));
  },
};

const create: Command = {
  path: ["plugin-data", "create"],
  summary: "Make a record, version 1; the data is JSON from --data or standard input",
  usage: "<plugin> <collection>",
  min: 2,
  max: 2,
  client: true,
  flags: [...SCOPE_FLAGS, DATA, flag("id", "string", "The id of the record (left out: the server makes one)", { value: "<id>" })],
  examples: ["agha plugin-data create notes note --data '{\"title\":\"Buy tea\"}'"],
  async run(ctx) {
    const id = ctx.flags.string("id");
    const record = await ctx.client.pluginData.create({ plugin: ctx.args[0]!, collection: ctx.args[1]!, data: await dataOf(ctx), ...(id === undefined ? {} : { id }), ...scopeOf(ctx) });
    ctx.print(record, () => recordPairs(record as RecordRow));
  },
};

const update: Command = {
  path: ["plugin-data", "update"],
  summary: "Replace the data of a record (--merge: its top-level keys); --version is the version you read, a stale one is version_conflict",
  usage: "<plugin> <collection> <id>",
  min: 3,
  max: 3,
  client: true,
  flags: [...SCOPE_FLAGS, DATA, flag("version", "number", "The version you read; another write since then is version_conflict", { value: "<n>" }), flag("merge", "boolean", "Merge the top-level keys of the data into the stored data")],
  examples: ["agha plugin-data update notes note rec_1 --version 2 --data '{\"title\":\"Buy milk\"}'"],
  async run(ctx) {
    const version = ctx.flags.number("version");
    const record = await ctx.client.pluginData.update({
      plugin: ctx.args[0]!,
      collection: ctx.args[1]!,
      id: ctx.args[2]!,
      data: await dataOf(ctx),
      ...(version === undefined ? {} : { version }),
      ...(ctx.flags.bool("merge") ? { merge: true } : {}),
      ...scopeOf(ctx),
    });
    ctx.print(record, () => recordPairs(record as RecordRow));
  },
};

const del: Command = {
  path: ["plugin-data", "delete"],
  summary: "Delete a record (soft: the id is free again)",
  usage: "<plugin> <collection> <id>",
  min: 3,
  max: 3,
  client: true,
  flags: [...SCOPE_FLAGS],
  examples: ["agha plugin-data delete notes note rec_1"],
  async run(ctx) {
    const result = await ctx.client.pluginData.delete({ plugin: ctx.args[0]!, collection: ctx.args[1]!, id: ctx.args[2]!, ...scopeOf(ctx) });
    ctx.print(result, () => (result.deleted ? "deleted" : "not found"));
  },
};

const batch: Command = {
  path: ["plugin-data", "batch"],
  summary: "Up to 100 writes in one transaction from a JSON file (an array of operations, or {\"ops\":[...]}); - is standard input",
  usage: "<plugin> <collection> <file|->",
  min: 3,
  max: 3,
  client: true,
  flags: [],
  examples: ["agha plugin-data batch notes note ops.json"],
  async run(ctx) {
    const input = await readJsonInput(ctx.io, ctx.args[2]!);
    const ops = Array.isArray(input) ? input : (input as { ops?: unknown } | null)?.ops;
    if (!Array.isArray(ops)) {
      throw new UsageError("the file is an array of operations, or an object with an ops array");
    }
    const result = await ctx.client.pluginData.batch({ plugin: ctx.args[0]!, collection: ctx.args[1]!, ops: ops as never });
    ctx.print(result, () => orNone(renderTable(["#", "result"], result.results.map((r, index) => [index + 1, "deleted" in r ? (r.deleted ? "deleted" : "not found") : `${r.id} v${r.version}`])), result.results.length, "results"));
  },
};

const FILE_USAGE = "<plugin> <collection> <id> <field>";

const filePut: Command = {
  path: ["plugin-data", "file", "put"],
  summary: "Store a local file in the file field of a record (a single-file field replaces its file); the bytes go raw",
  usage: `${FILE_USAGE} <path>`,
  min: 5,
  max: 5,
  client: true,
  flags: [...SCOPE_FLAGS, flag("name", "string", "The name to store (default: the file's name)", { value: "<name>" })],
  examples: ["agha plugin-data file put notes note rec_1 photo ./cat.png"],
  async run(ctx) {
    const path = ctx.args[4]!;
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(path);
    } catch {
      throw new UsageError(`cannot read ${path}`);
    }
    const file = await ctx.client.pluginData.files.put(
      { plugin: ctx.args[0]!, collection: ctx.args[1]!, id: ctx.args[2]!, field: ctx.args[3]!, name: ctx.flags.string("name") ?? basename(path), ...scopeOf(ctx) },
      bytes,
      { contentType: mediaTypeOf(path) },
    );
    ctx.print(file, () => `stored ${file.name} (${bytesLabel(file.bytes)})`);
  },
};

const fileGet: Command = {
  path: ["plugin-data", "file", "get"],
  summary: "Print the newest file of a field (or save it with --out)",
  usage: FILE_USAGE,
  min: 4,
  max: 4,
  client: true,
  flags: [...SCOPE_FLAGS, flag("out", "string", "Write the bytes to this file instead of standard output", { value: "<path>" }), flag("range", "string", "A byte range such as bytes=0-99", { value: "<range>" })],
  examples: ["agha plugin-data file get notes note rec_1 photo --out cat.png"],
  async run(ctx) {
    const range = ctx.flags.string("range");
    const download = await ctx.client.pluginData.files.get({ plugin: ctx.args[0]!, collection: ctx.args[1]!, id: ctx.args[2]!, field: ctx.args[3]!, ...scopeOf(ctx) }, range === undefined ? {} : { range });
    const out = ctx.flags.string("out");
    if (out !== undefined) {
      const bytes = await download.bytes();
      writeFileSync(out, bytes);
      ctx.note(`wrote ${bytesLabel(bytes.byteLength)} to ${out}`);
      if (ctx.json) {
        ctx.print({ path: out, bytes: bytes.byteLength, contentType: download.contentType }, () => "");
      }
      return;
    }
    ctx.io.stdout(await download.text());
  },
};

const fileRm: Command = {
  path: ["plugin-data", "file", "rm"],
  summary: "Remove the files of a field of a record",
  usage: FILE_USAGE,
  min: 4,
  max: 4,
  client: true,
  flags: [...SCOPE_FLAGS],
  examples: ["agha plugin-data file rm notes note rec_1 photo"],
  async run(ctx) {
    const result = await ctx.client.pluginData.files.delete({ plugin: ctx.args[0]!, collection: ctx.args[1]!, id: ctx.args[2]!, field: ctx.args[3]!, ...scopeOf(ctx) });
    ctx.print(result, () => (result.deleted ? "removed" : "no file"));
  },
};

const search: Command = {
  path: ["plugin-data", "search"],
  summary: "Search the vector field of a collection by words, by a vector or both (the closest first)",
  usage: "<plugin> <collection>",
  min: 2,
  max: 2,
  client: true,
  flags: [
    ...SCOPE_FLAGS,
    flag("mode", "string", "text, vector or hybrid (default hybrid)", { value: "<mode>" }),
    flag("text", "string", "The words to look for", { value: "<text>" }),
    flag("limit", "number", "The most results (1 to 200)", { value: "<n>" }),
  ],
  examples: ["agha plugin-data search notes note --mode text --text fox --limit 5"],
  async run(ctx) {
    const mode = ctx.flags.string("mode");
    const text = ctx.flags.string("text");
    const limit = ctx.flags.number("limit");
    const found = await ctx.client.pluginData.vectorSearch({
      plugin: ctx.args[0]!,
      collection: ctx.args[1]!,
      ...(mode === undefined ? {} : { mode: mode as never }),
      ...(text === undefined ? {} : { text }),
      ...(limit === undefined ? {} : { limit }),
      ...scopeOf(ctx),
    });
    ctx.print(found, () => orNone(renderTable(["id", "score", "data"], found.items.map((r) => [r.id, r.score.toFixed(3), inline((r.record as RecordRow).data, 80)])), found.items.length, "results"));
  },
};

export const PLUGIN_DATA_COMMANDS: readonly Command[] = [collections, schema, list, get, create, update, del, batch, filePut, fileGet, fileRm, search];
