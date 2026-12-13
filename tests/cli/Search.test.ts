import { describe, expect, test } from "bun:test";

import { SERVER, cli } from "./Support";

// Local validation: each case is refused with a usage error (exit 2) before any call is made.
const BAD: readonly (readonly [string, readonly string[], string])[] = [
  ["a label without =", ["search", "x", "--label", "team"], "--label is key=value"],
  ["a history flag with --memory", ["search", "x", "--memory", "--edge", "first"], "--edge is a history filter"],
  ["a memory flag without --memory", ["search", "x", "--kind", "fact"], "--kind is a memory filter"],
  ["a bad source", ["search", "x", "--source", "nope"], "--source is one of"],
  ["a bad min-relevance", ["search", "x", "--memory", "--min-relevance", "high"], "--min-relevance is a number or auto"],
  ["a bad turn range", ["sessions", "read", "ses_1", "--turns", "0-2"], "--turns is a-b"],
  ["turns with turn ids", ["sessions", "read", "ses_1", "--turns", "1-2", "--turn-id", "trn_1"], "exclusive"],
  ["a bad scope", ["sessions", "read", "ses_1", "--scope", "nope"], "--scope is one of"],
  ["file_units with another scope", ["sessions", "read", "ses_1", "--scope", "file_units", "--scope", "turn_full"], "stands alone"],
  ["a bad decision filter", ["models", "--decision", "bogus"], "--decision is one of native, structured, plain, any"],
  ["a path that is not a hit", ["sessions", "read", "sessions/ses_1/other"], "not a session id or a hit path"],
];

describe("search and sessions read refuse bad input", () => {
  test.each(BAD)("%s", async (_name, argv, message) => {
    const ran = await cli([...argv, ...SERVER]);
    expect(ran.code).toBe(2);
    expect(ran.err).toContain(message);
    expect(ran.fake.calls).toEqual([]);
  });
});
