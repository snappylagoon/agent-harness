import { describe, expect, test } from "bun:test";

import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";

// What a row cannot say: a declined confirm, a refused secret header, a body read from standard input.

describe("mcp, marketplace and session-types", () => {
  test.each([
    [["mcp", "disconnect", "docs"], "mcp.servers.disconnect"],
    [["mcp", "rm", "docs"], "mcp.servers.remove"],
    [["marketplace", "rm", "acme"], "marketplace.remove"],
  ])("%j asks first and a no sends nothing", async (argv, method) => {
    const script: Script = { [method]: {} };
    const no = await cli([...argv, ...SERVER], { script, stdin: ["n"] });
    expect(no.code).toBe(2);
    expect(no.fake.calls).toEqual([]);
  });

  test.each([
    [["mcp", "connect", "docs", "--header", "Authorization=Bearer abc"], "looks like a secret"],
    [["mcp", "connect", "docs", "--header", "nothing"], "NAME=VALUE"],
    [["mcp", "loading", "docs", "sometimes"], "always, on_demand"],
    [["marketplace", "add", "x", "--kind", "bundle"], "--kind is one of"],
    [["marketplace", "upload", "-"], "--name"],
  ])("%j is refused before any call", async (argv, text) => {
    const r = await cli([...argv, ...SERVER]);
    expect(r.code).toBe(2);
    expect(r.err).toContain(text);
    expect(r.fake.calls).toEqual([]);
  });

  test("session-types settings set reads the body from standard input and passes the flags", async () => {
    const settings = { sessionType: "chat", version: 4, config: {}, runtime: null, createdAt: null, createdBy: null };
    const script: Script = { "session_types.settings.update": { settings, changed: true } };
    const body = JSON.stringify({ config: { agent: { maxSteps: 5 } } });
    const r = await cli(["session-types", "settings", "set", "chat", "--expected-version", "3", "--replace", ...SERVER], { script, stdin: [body] });
    expect(r.code).toBe(0);
    expect(r.fake.calls[0]!.params).toEqual({ code: "chat", config: { agent: { maxSteps: 5 } }, replace: true, expected_version: 3 });
    expect(r.out).toContain("version 4");
  });
});
