import { describe, expect, test } from "bun:test";

import { missingOf, toolsOfOverlay } from "../../packages/host/src/BoundAgent";

// The mcp service of the kernel is `{ servers: { list() } }`: the bound agent reads the connected servers through it.
const root = (servers: readonly { id: string; status: string }[]) =>
  ({
    get: (name: string) => (name === "mcp" ? { servers: { list: () => servers } } : undefined),
    skills: { get: () => ({}) },
    tools: { ids: () => ["fx___echo", "fx___add", "other___run"] },
  }) as never;

describe("a bound agent over a host with MCP servers", () => {
  test("a connected server is not missing, a disconnected one is", () => {
    const servers = [
      { id: "fx", status: "connected" },
      { id: "down", status: "failed" },
    ];
    expect(missingOf(root(servers), { mcp: ["fx", "down"] } as never).mcp).toEqual(["down"]);
  });

  test("ask_user_question is a client tool: never missing, an unknown tool still is", () => {
    expect(missingOf(root([]), { tools: { enabled: ["ask_user_question", "nope"] } } as never).tools).toEqual(["nope"]);
  });

  test("an overlay that names the servers drops the tools of the others", () => {
    const servers = [
      { id: "fx", status: "connected" },
      { id: "other", status: "connected" },
    ];
    expect(toolsOfOverlay(root(servers), { mcp: ["fx"] } as never, undefined)).toEqual(["fx___echo", "fx___add"]);
  });
});
