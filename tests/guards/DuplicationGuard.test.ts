import { describe, expect, test } from "bun:test";

import { ratchetProblems } from "./Ratchet";
import { matchesOutside } from "./SourceScan";

// One definition of each small helper (report 08). A second one, under the helper's name or in its shape, fails here: import
// the shared one. Definitions that existed when the guard landed are recorded in `ratchet-exceptions.json` and may only shrink.

// A function declaration, or a top-level arrow, with one of the names.
const defines = (names: string): string => `\\bfunction\\s+(?:${names})\\b|^(?:export\\s+)?const\\s+(?:${names})\\s*=\\s*(?:async\\s*)?\\(`;

const RULES: readonly (readonly [helper: string, pattern: RegExp, homes: readonly string[]])[] = [
  ["mutex", /\bclass\s+(?:AsyncLock|Mutex|Lock)\b|\btail\s*:\s*Promise<void>/g, ["core/src/Async.ts"]],
  ["deferred", new RegExp(`${defines("deferred")}|Promise\\.withResolvers`, "gm"), ["core/src/Async.ts"]],
  ["withTimeout", new RegExp(`${defines("withTimeout|withDeadline|within|openWithin")}|\\bclass\\s+\\w*Time(?:d)?Out\\w*\\s+extends\\s+Error`, "gm"), ["core/src/Async.ts"]],
  ["jsonCopy", new RegExp(`JSON\\.parse\\(\\s*JSON\\.stringify\\(|${defines("jsonCopy|plainData|deepCopy|copied")}`, "gm"), ["core/src/JsonCopy.ts"]],
  ["newId", new RegExp(`${defines("newId|newUuid")}|\\brandomUUID\\(`, "gm"), ["core/src/Ids.ts"]],
  ["normalStatement", new RegExp(defines("normalStatement|normalised|normalized"), "gm"), ["core/src/MemoryText.ts"]],
  ["truncation", new RegExp(defines("truncate|truncated|cutWithin|shown|wellFormedPrefix|jobTextCapped|capped|cut"), "gm"), ["core/src/Truncate.ts"]],
  ["tokenEstimate", new RegExp(defines("roughTokens|roughTextTokens|estimateTokens|denseTextTokens"), "gm"), ["core/src/Tokens.ts", "core/src/TextTokens.ts", "core/src/ChunkTokens.ts"]],
];

describe("a helper has one definition", () => {
  test.each(RULES)(
    "%s",
    (helper, pattern, homes) => {
      expect(ratchetProblems(`dup:${helper}`, matchesOutside(pattern, homes))).toEqual([]);
    },
    30_000,
  );
});
