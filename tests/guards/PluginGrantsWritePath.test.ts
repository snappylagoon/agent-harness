import { expect, test } from "bun:test";

import { sourceFiles } from "./SourceScan";

// `plugin_grants` has ONE writer: `repositories/PluginGrants.ts` (`applyGrant`, with its stale-request rule).
// A file that names the entity to change it anywhere else would skip that rule. Naming the entity to define the schema is fine.

const HOME = "packages/storage/src/orm/mikro/repositories/PluginGrants.ts";
const WRITE = /\b(?:insert|update|delete|race|nativeInsert|nativeUpdate|nativeDelete|upsert|createQueryBuilder)\s*(?:<[^>]*>)?\(\s*PluginGrantEntity\b/g;

test("no file but the plugin grants repository writes plugin_grants", () => {
  const strays = sourceFiles()
    .filter((file) => !file.path.endsWith(HOME) && [...file.code.matchAll(WRITE)].length > 0)
    .map((file) => file.path);
  expect(strays).toEqual([]);
}, 120_000);
