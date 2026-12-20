import { expect, test } from "bun:test";

import { sourceFiles } from "./SourceScan";


const HOME = "packages/storage/src/orm/mikro/repositories/PluginGrants.ts";
const WRITE = /\b(?:insert|update|delete|race|nativeInsert|nativeUpdate|nativeDelete|upsert|createQueryBuilder)\s*(?:<[^>]*>)?\(\s*PluginGrantEntity\b/g;

test("no file but the plugin grants repository writes plugin_grants", () => {
  const strays = sourceFiles()
    .filter((file) => !file.path.endsWith(HOME) && [...file.code.matchAll(WRITE)].length > 0)
    .map((file) => file.path);
  expect(strays).toEqual([]);
}, 120_000);
