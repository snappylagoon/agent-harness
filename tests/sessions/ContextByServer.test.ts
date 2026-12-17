import { describe, expect, test } from "bun:test";

import { serverSharesOf, toolServerOf } from "@agent-harness/sessions/services/SessionContext";

// The tool definitions of a request, added up per MCP server (`server___tool`); the tools of no server are one row with a null server.

const def = (name: string | null, tokens: number, costUsd: string | null = null) => ({ kind: "tool_definition", name, tokens, costUsd });

describe("toolServerOf", () => {
  test.each([
    ["docs___search", "docs"],
    ["docs___a___b", "docs"],
    ["file_read", null],
    ["___x", null],
  ] as const)("%s belongs to %s", (name, server) => {
    expect(toolServerOf(name)).toBe(server);
  });
});

describe("serverSharesOf", () => {
  test("mixed MCP and built-in tools: one row per server, largest first, built-in tools together under a null server; other kinds are left out", () => {
    const rows = serverSharesOf([def("docs___search", 30, "0.1"), def("file_read", 50), def("docs___fetch", 25, "0.2"), def("git___log", 10), { kind: "user", name: null, tokens: 99, costUsd: null }]);
    expect(rows).toEqual([
      { server: "docs", tools: 2, tokens: 55, costUsd: "0.3" },
      { server: null, tools: 1, tokens: 50, costUsd: null },
      { server: "git", tools: 1, tokens: 10, costUsd: null },
    ]);
  });

  test("a server whose tools are all priced has the exact sum; an unpriced one has none", () => {
    expect(serverSharesOf([def("docs___a", 1, "0.1"), def("docs___b", 1, "0.2")])[0]?.costUsd).toBe("0.3");
    expect(serverSharesOf([def("docs___a", 1, "0.1"), def("docs___b", 1)])[0]?.costUsd).toBeNull();
  });

  test("no tool definitions: no rows", () => {
    expect(serverSharesOf([])).toEqual([]);
  });
});
