import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { cursorParam, limitParam, page } from "../wire/Pagination";
import { Timestamp } from "../wire/Primitives";
import { verbatim } from "../wire/Verbatim";
import { SubscriptionResult } from "../ws/Messages";
import { WatchGap } from "./Subscriptions";

// The public API of plugin data (docs/PLUGIN_DATA.md, "Public API"): a fixed generic method set over the collections plugins declare.
// The collection is a path segment, never a method name: a hot-loaded plugin needs no new route. The plugin's own field names live in
// `data`, open JSON that the case mapping leaves alone (a `z.record` is never mapped, docs/PROTOCOL.md).

/** The most operations of one batch: the same number as `PLUGIN_DATA_BATCH_MAX` in `packages/plugin-data` (a test keeps them equal). */
export const PLUGIN_DATA_API_BATCH_MAX = 100;

const str = z.string();
const root = `${HARNESS_PREFIX}/plugin-data`;
const one = `${root}/{plugin}/{collection}`;
const NEW = { host: "NEW", hostStatus: "NEW" } as const;

const plugin = str.min(1).meta({ description: "The plugin that declared the collection" });
const collection = str.min(1).meta({ description: "The collection's name" });
const recordId = str.min(1).meta({ description: "The record's id" });
const scopeKind = str.min(1).optional().meta({ description: "One of the collection's scopes (`user`, `project`, `session`, `global`). Left out: every scope of the collection the caller can name without an id (a read), or its first scope (a write)" });
const scopeId = str.min(1).optional().meta({ description: "Which user, project or session. Left out: the caller for `user`, `global` for `global`; a project or session needs it" });
const data = z.record(z.string(), z.unknown()).meta({ description: "The record's own fields: open JSON, checked against the collection's JSON Schema, never case-mapped" });
const version = z.number().int().positive();

export const PluginDataApiLevel = z.enum(["none", "read", "read_write"]).meta({ description: "What the plugin asked of the public API" });

export const PluginDataCollection = z.object({
  plugin,
  name: collection,
  tier: str,
  scopes: z.array(str),
  schema_version: z.number().int(),
  api: PluginDataApiLevel,
});

export const PluginDataSchema = PluginDataCollection.extend({
  schema: z.record(z.string(), z.unknown()).meta({ description: "The collection's JSON Schema for `data`" }),
  fields: z.record(z.string(), z.unknown()).optional().meta({ description: "The declared field types (what a filter may name)" }),
});

/** The record envelope: `data` is the plugin's own JSON. */
export const PluginDataRecord = z.object({
  id: str,
  version,
  data,
  created_at: Timestamp.nullable(),
  updated_at: Timestamp.nullable(),
  scope_kind: str,
  scope_id: str,
});

const orderParam = z.unknown().optional().meta({ description: "The order: `[{ field, dir }]` (the filter language of docs/PLUGIN_DATA.md)" });
const filterBody = z.record(z.string(), z.unknown()).optional().meta({ description: "A structured filter: `{ field, op, value }`, or `{ and: [...] }`, `{ or: [...] }`, `{ not: ... }`" });

const BatchOp = z.strictObject({
  op: z.enum(["create", "update", "upsert", "delete"]),
  id: str.min(1).optional().meta({ description: "A create may name its id; the others need it" }),
  data: data.optional().meta({ description: "Needed by create, update and upsert" }),
  version: version.optional().meta({ description: "An update's expected version" }),
  merge: z.boolean().optional().meta({ description: "An update merges the top-level keys of `data` into the stored data" }),
  scope_kind: scopeKind,
  scope_id: scopeId,
});

/** The ops a change event can carry (`PluginChangeOp` in `packages/core`). */
export const PLUGIN_DATA_SUBSCRIBE_OPS = ["create", "update", "delete"] as const;
export const PLUGIN_DATA_SUBSCRIBE_INCLUDES = ["ids", "full"] as const;

/** The change event of a plugin collection in wire spelling; `before` and `after` are null when `include` is `ids`. */
export const PluginDataChangeEvent = z.object({
  id: str,
  seq: z.number().int(),
  plugin,
  collection,
  record_id: str,
  op: z.enum(PLUGIN_DATA_SUBSCRIBE_OPS),
  before: z.record(z.string(), z.unknown()).nullable(),
  after: z.record(z.string(), z.unknown()).nullable(),
  changed: z.array(str).nullable(),
  version,
  schema_version: z.number().int(),
  scope_kind: str,
  scope_id: str,
  occurred_at: str,
  caused_by: z.record(z.string(), z.unknown()).nullable(),
  correlation_id: str.nullable(),
  depth: z.number().int(),
});

/** The kinds of a reaction action and the access levels of a woken agent: the same words as `PluginReactionActionKind` and `PluginReactionAccess` in `packages/core` (a test keeps them equal; the core imports this package, so it cannot be imported here). */
export const PLUGIN_REACTION_ACTION_KINDS = ["automation", "webhook", "agent_wake"] as const;
export const PLUGIN_REACTION_ACCESS_LEVELS = ["read", "write", "delete"] as const;

const reactionId = str.min(1).meta({ description: "The reaction's id" });
// The action keeps its snake_case names at every depth (the binding parser of the host reads them as written).
const ReactionActionInput = verbatim(
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("automation"), grant_id: str.min(1), script_id: str.min(1).optional() }),
    z.strictObject({ kind: z.literal("webhook"), url: str.min(1).meta({ description: "An http or https URL; the host makes the signing secret" }) }),
    z.strictObject({
      kind: z.literal("agent_wake"),
      session_id: str.min(1),
      template: str.min(1),
      tools: z.array(str.min(1)).meta({ description: "Exact tool names the woken turn may use (it may be empty): a tool outside the list is not offered" }),
      access: z.enum(PLUGIN_REACTION_ACCESS_LEVELS).meta({ description: "The most the woken turn may do" }),
    }),
  ]),
  "The action keeps its snake_case field names (the host's binding parser reads them as written)",
);
const PluginReaction = z.object({
  id: str,
  plugin,
  collection,
  scope_kind: str.nullable(),
  scope_id: str.nullable(),
  ops: z.array(str),
  filter: z.record(z.string(), z.unknown()).nullable(),
  action: verbatim(z.record(z.string(), z.unknown()), "The stored action, snake_case (a webhook shows its `secret_ref`, never the secret)"),
  enabled: z.boolean(),
  max_attempts: z.number().int(),
  backoff_seconds: z.array(z.number()),
  created_by: str,
  created_at: str.nullable(),
  cursor_seq: z.number().int(),
});
const ReactionApproval = z.object({
  session_id: str,
  tools: z.array(str),
  access: z.enum(PLUGIN_REACTION_ACCESS_LEVELS),
  asks_permission: z.literal(false).meta({ description: "A woken turn never asks for a permission: the binding is the approval" }),
});

const readErrors = ["plugin_data_not_found", "invalid_input", "forbidden_scope"] as const;
const writeErrors = ["plugin_data_not_found", "invalid_input", "forbidden_scope", "version_conflict", "plugin_data_quota"] as const;

export const pluginData = methodsOf([
  // Declared before `plugin_data.collections`: its alternative route `{plugin}` would otherwise match `openapi.json`.
  defineMethod({
    method: "plugin_data.openapi",
    transport: "rest",
    rest: { verb: "GET", route: `${root}/openapi.json`, status: 200 },
    summary: "The OpenAPI document of the fixed routes plus one schema and one set of paths per served collection, from the live registry",
    params: z.strictObject({}),
    result: z.record(z.string(), z.unknown()),
    errors: [],
    scope: Scope.PluginDataRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.collections",
    transport: "rest+ws",
    rest: { verb: "GET", route: root, status: 200, alt: [{ verb: "GET", route: `${root}/{plugin}` }] },
    summary: "The collections the public API serves: only those their plugin opened (`api`) and the user allowed",
    params: z.strictObject({ plugin: plugin.optional() }),
    result: page(PluginDataCollection),
    errors: [],
    scope: Scope.PluginDataRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.schema",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${one}/schema`, status: 200 },
    summary: "The manifest of one collection: scopes, version, JSON Schema and fields",
    params: z.strictObject({ plugin, collection }),
    result: PluginDataSchema,
    errors: ["plugin_data_not_found"],
    scope: Scope.PluginDataRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.list",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${one}/records`, status: 200 },
    summary: "The records of a collection in the scopes named (on one id the later scope wins), filtered and ordered; paged by `after`",
    params: z.strictObject({
      plugin,
      collection,
      scope_kind: scopeKind,
      scope_id: scopeId,
      filter: str.optional().meta({ description: "A structured filter as a JSON string" }),
      order: str.optional().meta({ description: "The order as a JSON string" }),
      after: cursorParam,
      limit: limitParam(1, 200, 50),
    }),
    result: page(PluginDataRecord),
    errors: [...readErrors, "invalid_cursor"],
    scope: Scope.PluginDataRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.query",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${one}/records/query`, status: 200, safe: true },
    summary: "The same as `plugin_data.list`, with the filter as a structured body (a large filter does not fit a URL)",
    params: z.strictObject({
      plugin,
      collection,
      scope_kind: scopeKind,
      scope_id: scopeId,
      filter: filterBody,
      order: orderParam,
      after: cursorParam,
      limit: limitParam(1, 200, 50),
    }),
    result: page(PluginDataRecord),
    errors: [...readErrors, "invalid_cursor"],
    scope: Scope.PluginDataRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.get",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${one}/records/{id}`, status: 200 },
    summary: "One record; with no scope named, the later scope of the collection that holds the id wins",
    params: z.strictObject({ plugin, collection, id: recordId, scope_kind: scopeKind, scope_id: scopeId }),
    result: PluginDataRecord,
    errors: readErrors,
    scope: Scope.PluginDataRead,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.create",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${one}/records`, status: 201 },
    summary: "Make a record, version 1; an id that exists is `version_conflict`",
    params: z.strictObject({ plugin, collection, data, id: recordId.optional(), scope_kind: scopeKind, scope_id: scopeId }),
    result: PluginDataRecord,
    errors: writeErrors,
    scope: Scope.PluginDataWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "plugin_data.update",
    transport: "rest+ws",
    rest: { verb: "PATCH", route: `${one}/records/{id}`, status: 200 },
    summary: "Replace the data of a record (or merge its top-level keys); `version` is the version the caller read, a stale one is `version_conflict`",
    params: z.strictObject({
      plugin,
      collection,
      id: recordId,
      data,
      version: version.optional().meta({ description: "The version the caller read (REST: the `If-Match` header, the `ETag` of the record, is the same; if both are sent they must agree). Left out: last writer wins" }),
      merge: z.boolean().optional(),
      scope_kind: scopeKind,
      scope_id: scopeId,
    }),
    result: PluginDataRecord,
    errors: writeErrors,
    scope: Scope.PluginDataWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "plugin_data.delete",
    transport: "rest+ws",
    rest: { verb: "DELETE", route: `${one}/records/{id}`, status: 200 },
    summary: "Delete a record (soft: the row stays, the id is free again); whether a live record was there",
    params: z.strictObject({ plugin, collection, id: recordId, scope_kind: scopeKind, scope_id: scopeId }),
    result: z.object({ deleted: z.boolean() }),
    errors: writeErrors,
    scope: Scope.PluginDataWrite,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.batch",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${one}/records/batch`, status: 200 },
    summary: "Up to 100 writes in one transaction: all of them or none; one result per operation, in order",
    params: z.strictObject({ plugin, collection, ops: z.array(BatchOp).min(1).max(PLUGIN_DATA_API_BATCH_MAX) }),
    result: z.object({ results: z.array(z.union([PluginDataRecord, z.object({ deleted: z.boolean() })])) }),
    errors: writeErrors,
    scope: Scope.PluginDataWrite,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "plugin_data.reactions.create",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${one}/reactions`, status: 201 },
    summary: "Bind a change of this collection to an action; for an `agent_wake` the answer echoes `approval`: the one approval, by the user, of the tools and the access level the woken turns get (they never ask again)",
    params: z.strictObject({
      plugin,
      collection,
      ops: z.array(z.enum(PLUGIN_DATA_SUBSCRIBE_OPS)).min(1).meta({ description: "The change ops that fire the reaction" }),
      filter: filterBody,
      scope_kind: scopeKind,
      scope_id: scopeId,
      enabled: z.boolean().optional(),
      max_attempts: z.number().int().positive().optional(),
      backoff_seconds: z.array(z.number().int().nonnegative()).optional(),
      action: ReactionActionInput,
    }),
    result: z.object({ reaction: PluginReaction, secret: str.optional().meta({ description: "A webhook's signing secret, answered once" }), approval: ReactionApproval.optional() }),
    errors: ["plugin_data_not_found", "invalid_input", "forbidden_scope", "reaction_invalid", "webhook_url_invalid"],
    scope: Scope.PluginDataAdmin,
    ...NEW,
    idempotent: false,
  }),
  defineMethod({
    method: "plugin_data.reactions.list",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${one}/reactions`, status: 200 },
    summary: "The reactions bound to this collection",
    params: z.strictObject({ plugin, collection, enabled: z.boolean().optional() }),
    result: z.object({ reactions: z.array(PluginReaction) }),
    errors: ["plugin_data_not_found", "forbidden_scope"],
    scope: Scope.PluginDataAdmin,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.reactions.get",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${one}/reactions/{id}`, status: 200 },
    summary: "One reaction of this collection",
    params: z.strictObject({ plugin, collection, id: reactionId }),
    result: z.object({ reaction: PluginReaction }),
    errors: ["reaction_not_found", "forbidden_scope"],
    scope: Scope.PluginDataAdmin,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.reactions.delete",
    transport: "rest+ws",
    rest: { verb: "DELETE", route: `${one}/reactions/{id}`, status: 200 },
    summary: "Delete a reaction of this collection (a webhook's secret goes with it)",
    params: z.strictObject({ plugin, collection, id: reactionId }),
    result: z.strictObject({}),
    errors: ["reaction_not_found", "forbidden_scope"],
    scope: Scope.PluginDataAdmin,
    ...NEW,
    idempotent: true,
  }),
  defineMethod({
    method: "plugin_data.subscribe",
    transport: "ws",
    summary: "The change events of a collection (create, update, delete) from a cursor, then live; the same stream as Server-Sent Events",
    params: z.strictObject({
      plugin,
      collection,
      scope_kind: scopeKind,
      scope_id: scopeId,
      ops: z.array(z.enum(PLUGIN_DATA_SUBSCRIBE_OPS)).min(1).optional().meta({ description: "Only these ops. Left out: all three" }),
      include: z.enum(PLUGIN_DATA_SUBSCRIBE_INCLUDES).default("ids").meta({ description: "`ids`: `before` and `after` are null (refetch the record); `full`: the record data too" }),
      filter: filterBody,
      after: str.optional().meta({ description: "The last seq the client has" }),
    }),
    result: SubscriptionResult,
    errors: readErrors,
    scope: Scope.PluginDataRead,
    stream: {
      sse: { route: `${one}/events` },
      event: z.union([WatchGap, PluginDataChangeEvent]),
      cursor: "the event's seq (a positive integer as a string)",
      replay: "from `after`: every matching event after that seq; a gap marker when it is older than the log keeps. Without `after` live only",
    },
    ...NEW,
    idempotent: true,
  }),
]);
