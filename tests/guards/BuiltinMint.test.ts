import { describe, expect, test } from "bun:test";

import { matchesOutside } from "./SourceScan";

// Only the host mints a built-in hook (`builtinHook`, packages/agent/src/hooks/Dispatcher.ts). Outside `packages/host/src` and
// `packages/agent/src/hooks` no source claims `builtin: true` or spells a `builtin:` hook id. Strict zero: no ratchet exceptions.

const HOMES = ["packages/host/src/", "packages/agent/src/hooks/"];

const outside = (pattern: RegExp): Record<string, number> => {
  const found = matchesOutside(pattern, []);
  return Object.fromEntries(Object.entries(found).filter(([path]) => !HOMES.some((home) => path.startsWith(home))));
};

describe("built-in hooks are minted by the host only", () => {
  test("no `builtin: true` outside the host and the hooks module", () => {
    expect(outside(/\bbuiltin\s*:\s*true\b/g)).toEqual({});
  }, 60_000);

  test("no `builtin:` hook id literal outside the host and the hooks module", () => {
    expect(outside(/["'`]builtin:[a-z_]+/g)).toEqual({});
  }, 60_000);
});
