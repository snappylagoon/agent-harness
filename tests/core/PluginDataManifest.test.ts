import { describe, expect, test } from "bun:test";

import {
  PLUGIN_DATA_TRANSITIONS,
  PluginDataApi,
  PluginDataEventKind as E,
  PluginDataState as S,
  PluginDataTier,
  checkTableName,
  createSchemaValidator,
  isValidCollectionName,
  parsePluginCollection,
  pluginTableName,
  transitionCollection,
  type PluginDataLifecycle,
  type PluginDataLifecycleEvent,
} from "@agent-harness/core";

describe("plugin data names", () => {
  test.each([
    ["notes", true],
    ["task-list", true],
    ["a1-b2", true],
    ["Notes", false],
    ["a--b", false],
    ["-a", false],
    ["a-", false],
    ["1a", false],
    ["a_b", false],
    ["", false],
  ])("collection name %p valid=%p", (name, valid) => {
    expect(isValidCollectionName(name)).toBe(valid);
  });

  test("table name maps hyphens to underscores", () => {
    expect(pluginTableName("my-plugin", "task-list")).toBe("plg_my_plugin__task_list");
  });

  // "plg_" (4) + plugin + "__" (2) + collection
  test.each([
    [62, true],
    [63, true],
    [64, false],
  ])("table name of %p bytes ok=%p", (bytes, ok) => {
    const collection = "c".repeat(bytes - 6 - 1);
    expect(checkTableName("p", collection).ok).toBe(ok);
  });
});

const SCHEMA = { type: "object", properties: { title: { type: "string" } }, required: ["title"] };
const base = { name: "notes", schema_version: 1, schema: SCHEMA };

describe("parsePluginCollection", () => {
  test("a minimal manifest gets the defaults", () => {
    const result = parsePluginCollection(base, "demo");
    expect(result.ok && result.manifest).toMatchObject({ tier: PluginDataTier.Document, scopes: ["user"], api: PluginDataApi.None });
  });

  test.each([
    ["bad scope", { ...base, scopes: ["user", "galaxy"] }, "scopes[1]"],
    ["duplicate scope", { ...base, scopes: ["user", "user"] }, "scopes[1]"],
    ["table tier without fields", { ...base, tier: "table" }, "fields"],
    ["invalid JSON Schema", { ...base, schema: { type: "nope" } }, "schema"],
    ["bad name", { ...base, name: "Bad--name" }, "name"],
    [
      "vector field not declared",
      { ...base, tier: "table", fields: { title: { type: "text" } }, vector: { field: "emb", from: "title", model: "m", dimension: 8, metric: "cosine" } },
      "vector.field",
    ],
  ])("%s reports a path", (_label, raw, path) => {
    const result = parsePluginCollection(raw, "demo");
    expect(!result.ok && result.errors.map((e) => e.path)).toContain(path);
  });
});

describe("validateRecord", () => {
  const validator = createSchemaValidator();
  test.each([
    [{ title: "x" }, true, ""],
    [{ title: 3 }, false, "title"],
    [{}, false, ""],
  ])("record %p ok=%p", (data, ok, path) => {
    const result = validator.validateRecord("demo", base, data);
    expect(result.ok).toBe(ok);
    if (!result.ok) {
      expect(result.errors[0]?.path).toBe(path);
    }
  });
});

describe("collection lifecycle", () => {
  const declared: PluginDataLifecycle = { state: S.Declared, version: 1 };
  const migrating: PluginDataLifecycle = { state: S.Migrating, from_version: 1, to_version: 2 };
  const active: PluginDataLifecycle = { state: S.Active, version: 2 };
  const disabled: PluginDataLifecycle = { state: S.Disabled, version: 2 };
  const removing: PluginDataLifecycle = { state: S.Removing, version: 2 };
  const failed: PluginDataLifecycle = { state: S.Failed, reason: "boom", serving_version: 1, failed_version: 2 };
  const removed: PluginDataLifecycle = { state: S.Removed };

  test.each<[string, PluginDataLifecycle, PluginDataLifecycleEvent, S]>([
    ["declared -> migrating", declared, { kind: E.MigrationStarted, to_version: 1 }, S.Migrating],
    ["migrating -> active", migrating, { kind: E.MigrationSucceeded, version: 2 }, S.Active],
    ["migrating -> failed", migrating, { kind: E.MigrationFailed, version: 2, reason: "boom" }, S.Failed],
    ["failed -> migrating (retry)", failed, { kind: E.MigrationStarted, to_version: 2 }, S.Migrating],
    ["active -> migrating (upgrade)", active, { kind: E.MigrationStarted, to_version: 3 }, S.Migrating],
    ["active -> disabled", active, { kind: E.Disable }, S.Disabled],
    ["disabled -> active", disabled, { kind: E.Enable }, S.Active],
    ["active -> removing", active, { kind: E.RemoveRequested }, S.Removing],
    ["disabled -> removing", disabled, { kind: E.RemoveRequested }, S.Removing],
    ["removing -> removed", removing, { kind: E.RemoveCompleted }, S.Removed],
    ["removed -> declared", removed, { kind: E.Declare, version: 1 }, S.Declared],
  ])("legal: %s", (_label, from, event, to) => {
    const result = transitionCollection(from, event);
    expect(result.applied).toBe(true);
    expect(result.state.state).toBe(to);
  });

  test.each<[string, PluginDataLifecycle, PluginDataLifecycleEvent]>([
    ["declared cannot be disabled", declared, { kind: E.Disable }],
    ["removed cannot be enabled", removed, { kind: E.Enable }],
    ["active cannot complete a removal", active, { kind: E.RemoveCompleted }],
    ["stale success is ignored", migrating, { kind: E.MigrationSucceeded, version: 1 }],
    ["stale upgrade is ignored", active, { kind: E.MigrationStarted, to_version: 1 }],
  ])("unchanged: %s", (_label, from, event) => {
    const result = transitionCollection(from, event);
    expect(result.applied).toBe(false);
    expect(result.state).toBe(from);
  });

  test("failed keeps the serving version", () => {
    const result = transitionCollection(migrating, { kind: E.MigrationFailed, version: 2, reason: "boom" });
    expect(result.state).toEqual(failed);
  });

  test("the table has an entry for every state", () => {
    expect(Object.keys(PLUGIN_DATA_TRANSITIONS).sort()).toEqual(Object.values(S).sort());
  });
});
