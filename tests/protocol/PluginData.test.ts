import { describe, expect, test } from "bun:test";

import { PluginReactionAccess, PluginReactionActionKind } from "@agent-harness/core";
import { PLUGIN_DATA_BATCH_MAX } from "@agent-harness/plugin-data";
import { fromWire, toWire } from "@agent-harness/protocol/case/Case";
import { METHOD_LIST, PLUGIN_DATA_API_BATCH_MAX } from "@agent-harness/protocol/methods/index";
import { PLUGIN_REACTION_ACCESS_LEVELS, PLUGIN_REACTION_ACTION_KINDS, PluginDataRecord } from "@agent-harness/protocol/methods/PluginData";
import { Scope } from "@agent-harness/protocol/Scopes";

// The catalogue of `plugin_data.*` (docs/PLUGIN_DATA.md, "Public API"): the shape of the fixed method set, and the case guard that
// leaves the plugin's own field names alone.

const methods = METHOD_LIST.filter((method) => method.method.startsWith("plugin_data."));

describe("the plugin_data methods", () => {
  test("a read is plugin_data:read, a write plugin_data:write, and every method is a REST and a WebSocket one (subscribe: WebSocket and SSE)", () => {
    const reactions = ["create", "list", "get", "delete"].map((name) => `reactions.${name}`);
    const writes = ["create", "update", "delete", "batch"].map((name) => `plugin_data.${name}`);
    expect(methods.map((method) => method.method).sort()).toEqual(["openapi", "collections", "schema", "list", "query", "get", "subscribe", ...["create", "update", "delete", "batch"], ...reactions].map((name) => `plugin_data.${name}`).sort());
    for (const method of methods) {
      expect(method.scope).toBe(method.method.startsWith("plugin_data.reactions.") ? Scope.PluginDataAdmin : writes.includes(method.method) ? Scope.PluginDataWrite : Scope.PluginDataRead);
      expect(method.transport).toBe(method.method === "plugin_data.subscribe" ? "ws" : method.method === "plugin_data.openapi" ? "rest" : "rest+ws");
    }
  });

  test("the reaction kinds and access levels are the core's", () => {
    expect([...PLUGIN_REACTION_ACTION_KINDS]).toEqual(Object.values(PluginReactionActionKind));
    expect([...PLUGIN_REACTION_ACCESS_LEVELS]).toEqual(Object.values(PluginReactionAccess));
  });

  test("the batch cap is the service's", () => {
    expect(PLUGIN_DATA_API_BATCH_MAX).toBe(PLUGIN_DATA_BATCH_MAX);
  });
});

describe("the case guard", () => {
  const wire = { id: "r1", version: 1, data: { camelKey: { snake_key: 1, deepCamel: [{ inner_one: true }] } }, created_at: null, updated_at: null, scope_kind: "user", scope_id: "u" };
  const sdk = { id: "r1", version: 1, data: wire.data, createdAt: null, updatedAt: null, scopeKind: "user", scopeId: "u" };

  test.each([
    ["fromWire", () => fromWire(PluginDataRecord, wire), sdk],
    ["toWire", () => toWire(PluginDataRecord, sdk), wire],
  ] as const)("%s maps the envelope and leaves the keys of data alone", (_name, run, expected) => {
    expect(run()).toEqual(expected);
  });
});
