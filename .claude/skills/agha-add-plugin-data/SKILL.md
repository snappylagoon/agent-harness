---
name: agha-add-plugin-data
description: Checklist for adding durable state to a plugin through `ctx.data` (a collection in the document or table tier, with scopes, files, vectors, change events and an optional public API). Use when a plugin needs to store records, declares a collection manifest, adds a field or migration, or opens a collection to the REST or WebSocket API.
---

# Add plugin data

Read `docs/PLUGIN_DATA.md` first. The model to copy is `packages/plugin-notes-data` (a pure `notesManifest` and a plugin that calls `ctx.data`).

## Checklist

1. Manifest: plain data only (no functions, no class instances). Put it in a pure function so tests can import it.
2. Names: lowercase words with single hyphens. The table name `plg_<plugin>__<collection>` must fit 63 bytes (`checkTableName`).
3. Tier: `document` for a flexible shape. `table` when you need typed columns and indexes (`fields` is then required).
4. Scopes: list the scopes the data lives in. Scope is data (`scope_kind`, `scope_id`), never a second collection.
5. Versions: raise `schema_version` for every schema change. Never edit a released schema or migration step: a changed checksum is refused. In the table tier a drop or rename needs an explicit `migrations` step.
6. Vector and file fields: declare `vector` (model, dimension) and `file` (size, mime types) in the manifest. They have no column.
7. API: `api` is closed by default. Open it in the manifest and list the key in `apiAllow` of the `data` row.
8. Change events: write only through the collection handle. `writeRecord` is the one writer (`tests/guards/PluginWritePath.test.ts`). Never write `plugin_records` or `plugin_events` elsewhere.
9. Unattended work: an agent woken by a reaction or run unattended never asks for permission. Do not add a tool path that needs an ask.
10. Bundle safety: load the `bundle-safety` skill. Options are plain data or `{ source: () => value }`.
11. Register: add the module to `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts`) and a row to `apps/agent-harness-api/resources/plugins.desktop.yaml`. Set the optional `data` field of `definePlugin`.
12. Docs and tests: update `docs/PLUGIN_DATA.md` and `CHANGELOG.md`. Add one short table-driven test (see `tests/plugin-data/NotesExample.test.ts`). Run `bun run golden`.
