import { join } from "node:path";

import type { Row } from "./Row";

const OPS = join(import.meta.dir, "..", "fixtures", "plugin-data-ops.json");
const at = "2026-12-02T09:00:00.000Z";
const rec = { id: "rec_1", version: 2, data: { title: "Buy tea", done_at: null }, createdAt: at, updatedAt: at, scopeKind: "user", scopeId: "u1" };
const col = { plugin: "notes", name: "note", tier: "store", scopes: ["user"], schemaVersion: 1, api: "read_write" };
const SHOWN = ["rec_1", "Buy tea"];

export const ROWS: readonly Row[] = [
  { name: "plugin-data collections", argv: ["plugin-data", "collections", "notes"], script: { "plugin_data.collections": { items: [col], nextCursor: null } }, method: "plugin_data.collections", params: { plugin: "notes" }, human: ["notes", "note", "read_write"], json: { items: [{ name: "note" }] } },
  { name: "plugin-data schema", argv: ["plugin-data", "schema", "notes", "note"], script: { "plugin_data.schema": { ...col, schema: { type: "object" } } }, method: "plugin_data.schema", params: { plugin: "notes", collection: "note" }, human: ["notes", "object"], json: { name: "note" } },
  { name: "plugin-data list", argv: ["plugin-data", "list", "notes", "note", "--limit", "5", "--after", "c1", "--scope-kind", "user"], script: { "plugin_data.list": { items: [rec], nextCursor: null } }, method: "plugin_data.list", params: { plugin: "notes", collection: "note", limit: 5, after: "c1", scope_kind: "user" }, human: SHOWN, json: { items: [{ id: "rec_1" }] } },
  { name: "plugin-data get", argv: ["plugin-data", "get", "notes", "note", "rec_1"], script: { "plugin_data.get": rec }, method: "plugin_data.get", params: { plugin: "notes", collection: "note", id: "rec_1" }, human: SHOWN, json: { id: "rec_1", version: 2 } },
  // The data keys keep their spelling: the case mapping never touches them.
  { name: "plugin-data create", argv: ["plugin-data", "create", "notes", "note", "--data", "{\"title\":\"Buy tea\",\"done_at\":null}"], script: { "plugin_data.create": rec }, method: "plugin_data.create", params: { plugin: "notes", collection: "note", data: { title: "Buy tea", done_at: null } }, human: SHOWN, json: { id: "rec_1" } },
  { name: "plugin-data update", argv: ["plugin-data", "update", "notes", "note", "rec_1", "--version", "2", "--data", "{\"title\":\"Buy tea\"}"], script: { "plugin_data.update": rec }, method: "plugin_data.update", params: { plugin: "notes", collection: "note", id: "rec_1", data: { title: "Buy tea" }, version: 2 }, human: SHOWN, json: { id: "rec_1" } },
  { name: "plugin-data delete", argv: ["plugin-data", "delete", "notes", "note", "rec_1"], script: { "plugin_data.delete": { deleted: true } }, method: "plugin_data.delete", params: { plugin: "notes", collection: "note", id: "rec_1" }, human: ["deleted"], json: { deleted: true } },
  { name: "plugin-data batch", argv: ["plugin-data", "batch", "notes", "note", OPS], script: { "plugin_data.batch": { results: [{ deleted: true }] } }, method: "plugin_data.batch", params: { plugin: "notes", collection: "note", ops: [{ op: "delete", id: "rec_1" }] }, human: ["deleted"], json: { results: [{ deleted: true }] } },
  { name: "plugin-data file put", argv: ["plugin-data", "file", "put", "notes", "note", "rec_1", "photo", OPS], script: { "plugin_data.files.put": { name: "plugin-data-ops.json", bytes: 2048 } }, method: "plugin_data.files.put", params: { plugin: "notes", collection: "note", id: "rec_1", field: "photo", name: "plugin-data-ops.json" }, human: ["stored plugin-data-ops.json", "2.0 KB"], json: { name: "plugin-data-ops.json" } },
  { name: "plugin-data file rm", argv: ["plugin-data", "file", "rm", "notes", "note", "rec_1", "photo"], script: { "plugin_data.files.delete": { deleted: true } }, method: "plugin_data.files.delete", params: { plugin: "notes", collection: "note", id: "rec_1", field: "photo" }, human: ["removed"], json: { deleted: true } },
  { name: "plugin-data search", argv: ["plugin-data", "search", "notes", "note", "--mode", "text", "--text", "fox", "--limit", "3"], script: { "plugin_data.vector_search": { items: [{ id: "rec_1", score: 0.9, record: rec }] } }, method: "plugin_data.vector_search", params: { plugin: "notes", collection: "note", mode: "text", text: "fox", limit: 3 }, human: ["rec_1", "0.900"], json: { items: [{ id: "rec_1" }] } },
];
