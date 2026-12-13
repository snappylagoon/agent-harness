import { describe, expect, spyOn, test } from "bun:test";

import { scopedClient } from "@agent-harness/app/modules/ScopedClient";

// The narrowed client of a code module: a call is let through when its scope is declared (or open), and is a teaching error otherwise.

const real = {
  token: "secret",
  sessions: { list: async () => "listed", create: async () => "created" },
  meta: { info: async () => "info" },
  turns: { queue: { list: async () => "queued" } },
};
const call = (client: Record<string, unknown>, path: string): unknown => {
  const fn = path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], client);
  return (fn as () => unknown)();
};

describe("scopedClient", () => {
  const rows: { name: string; scopes: string[]; path: string; allowed: boolean }[] = [
    { name: "a declared scope", scopes: ["sessions:read"], path: "sessions.list", allowed: true },
    { name: "a nested namespace", scopes: ["sessions:read"], path: "turns.queue.list", allowed: true },
    { name: "an any-caller method needs no scope", scopes: [], path: "meta.info", allowed: true },
    { name: "a write scope that is not declared", scopes: ["sessions:read"], path: "sessions.create", allowed: false },
    { name: "no scope at all", scopes: [], path: "sessions.list", allowed: false },
    { name: "an admin method, even with the any-caller scope declared", scopes: ["*"], path: "memory.labels.create", allowed: false },
  ];
  test.each(rows)("$name", async ({ scopes, path, allowed }) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const client = scopedClient(real, scopes, "demo");
    if (allowed) {
      expect(await call(client, path)).toBeString();
    } else {
      expect(() => call(client, path)).toThrow(/needs scope .*; add it to requires\.scope in ui\.plugin\.json/);
    }
    warn.mockRestore();
  });

  test("a denied call warns once, however often it is made", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const client = scopedClient(real, [], "demo") as { sessions: { list(): unknown } };
    expect(() => client.sessions.list()).toThrow();
    expect(() => client.sessions.list()).toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test("exposes no token, transport, raw client, unknown namespace or then, and is frozen", () => {
    const client = scopedClient(real, ["sessions:read"], "demo") as Record<string, unknown>;
    for (const key of ["token", "then", "call", "close", "kind", "nothing"]) {
      expect(client[key]).toBeUndefined();
    }
    expect(Object.isFrozen(client)).toBe(true);
    expect(Object.isFrozen(client["sessions"])).toBe(true);
  });
});
