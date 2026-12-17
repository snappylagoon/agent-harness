import { expect, test } from "bun:test";

import { pluginDataOpenApi, toOpenApi } from "@agent-harness/protocol";
import type { PluginDataOpenApiCollection } from "@agent-harness/protocol";

const schema = { type: "object", properties: { title: { type: "string" } } };
const one = (name: string, api: PluginDataOpenApiCollection["api"]): PluginDataOpenApiCollection => ({ plugin: "notes", name, scopes: ["user"], api, schema, schema_version: 1 });
const base = toOpenApi();
const records = (name: string): string => `/api/v1/harness/plugin-data/notes/${name}/records`;
type Doc = { paths: Record<string, Record<string, Record<string, unknown>>>; components: { schemas: Record<string, { properties: { data: unknown } }> } };
const made = (collections: PluginDataOpenApiCollection[]): Doc => pluginDataOpenApi(base, collections) as unknown as Doc;

test("each served collection gets a record schema and its own paths; a closed one gets nothing", () => {
  const doc = made([one("read", "read"), one("write", "read_write"), one("closed", "none")]);
  expect(Object.keys(doc.components.schemas).filter((name) => name.startsWith("notes."))).toEqual(["notes.read", "notes.write"]);
  expect(doc.components.schemas["notes.read"]!.properties.data).toEqual(schema);
  expect(Object.keys(doc.paths[records("read")]!)).toEqual(["get"]);
  expect(Object.keys(doc.paths[records("write")]!).sort()).toEqual(["get", "post"]);
  expect(doc.paths[records("write")]!["post"]!["x-collection"]).toBe("notes.write");
  expect(doc.paths[records("closed")]).toBeUndefined();
});

test("a collection added to the list shows at once, and the fixed document is not changed", () => {
  expect(made([one("a", "read")]).paths[records("b")]).toBeUndefined();
  expect(made([one("a", "read"), one("b", "read")]).paths[records("b")]).toBeDefined();
  expect(Object.keys((base as unknown as Doc).paths).some((path) => path.includes("/notes/"))).toBe(false);
});
