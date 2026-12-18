import { describe, expect, test } from "bun:test";

import { COMPUTER_TOOL_NAMES, TokenCountMethod, ToolGroupErrorCode, toolGroupSlug } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { deleteToolGroup, deriveToolGroups, listToolGroups, putToolGroup, resolveGroupMembers, resolveToolGroup } from "@agent-harness/host/methods/ToolGroups";
import type { GroupedTool } from "@agent-harness/host/methods/ToolGroups";
import { newToolGroup } from "@agent-harness/sessions/records/index";
import { fresh } from "../db/support";

// Tool groups (docs/TOOL_GROUPS.md): the pure builder and resolver against a fixed registry of two plugins and two MCP servers,
// then the three methods over a store.

const tool = (name: string, access: "read" | "write", plugin: string | null, server: string | null = null, enabled = true, tokens = 10) => ({
  name,
  description: "",
  access,
  enabled,
  workspace: null,
  plugin,
  server,
  tokens,
  tokensMethod: "estimate" as const,
  scope: null,
  linkedSkill: null,
  groups: [] as string[],
});

const TOOLS = [
  tool("bash", "write", "builtin"),
  tool("file_read", "read", "builtin"),
  tool("browser_open", "write", "browser"),
  tool("browser_read", "read", "browser", null, false),
  tool("computer_apps", "read", "computer-tools"),
  tool("computer_click", "write", "computer-tools"),
  tool("docs___search", "read", "mcp-servers", "docs"),
  tool("docs___edit", "write", "mcp-servers", "docs"),
  tool("tickets___list", "read", "mcp-servers", "tickets"),
];
const NAMES = TOOLS.map((one) => one.name);

describe("the derived groups", () => {
  const groups = deriveToolGroups(TOOLS as readonly GroupedTool[]);
  const membersOf = (id: string) => groups.find((group) => group.id === id)?.members;

  test.each([
    ["topic:shell", ["bash"]],
    ["topic:files", ["file_read"]],
    ["topic:browser", ["browser_open", "browser_read"]],
    ["topic:computer", ["computer_apps", "computer_click"]],
    ["mcp:docs", ["docs___search", "docs___edit"]],
    ["mcp:tickets", ["tickets___list"]],
  ])("%s holds its tools", (id, members) => {
    expect(membersOf(id)).toEqual(members);
  });

  test("a tool of an MCP server is in its server's group only, and access or plugin make no group", () => {
    expect(groups.filter((group) => group.members.includes("docs___edit")).map((group) => group.id)).toEqual(["mcp:docs"]);
    expect(groups.every((group) => /^(topic|mcp):/.test(group.id))).toBe(true);
  });

  test("the topics come in the table's order, then the servers by name", () => {
    expect(groups.map((group) => group.id)).toEqual(["topic:files", "topic:shell", "topic:browser", "topic:computer", "mcp:docs", "mcp:tickets"]);
  });

  test("all eight computer tools are in topic:computer", () => {
    const all = deriveToolGroups(COMPUTER_TOOL_NAMES.map((name) => tool(name, "read", "computer-tools")) as readonly GroupedTool[]);
    expect(all.find((group) => group.id === "topic:computer")?.members).toEqual([...COMPUTER_TOOL_NAMES]);
  });

  test("a tool the table does not know is in Other, so it is never ungrouped", () => {
    const withOwn = deriveToolGroups([...(TOOLS as readonly GroupedTool[]), { name: "my_own_tool", access: "read", plugin: "mine", server: null }]);
    expect(withOwn.find((group) => group.id === "topic:other")?.members).toEqual(["my_own_tool"]);
  });
});

describe("resolving members against the registry", () => {
  test.each([
    ["an exact name", ["bash"], ["bash"]],
    ["a pattern", ["browser_*"], ["browser_open", "browser_read"]],
    ["a pattern over a server", ["docs___*"], ["docs___search", "docs___edit"]],
    ["a name that is not mounted", ["nothing_here"], []],
    ["a pattern that matches nothing", ["zzz_*"], []],
    ["a name twice and a pattern that overlaps it", ["browser_open", "browser_*"], ["browser_open", "browser_read"]],
    ["a name and an unknown one", ["bash", "nothing_here"], ["bash"]],
  ])("%s", (_label, members, expected) => {
    expect(resolveGroupMembers(members, NAMES)).toEqual(expected);
  });

  test("overlapping groups share a tool, and the counts follow the resolved tools", () => {
    const one = resolveToolGroup({ id: "a", name: "A", description: "", kind: "custom", members: ["browser_*"] }, TOOLS);
    const two = resolveToolGroup({ id: "b", name: "B", description: "", kind: "custom", members: ["browser_read", "ghost"] }, TOOLS);
    expect(one).toMatchObject({ memberCount: 2, enabledCount: 1, tokens: 20, tools: ["browser_open", "browser_read"] });
    expect(two).toMatchObject({ memberCount: 1, tools: ["browser_read"] });
  });
});

describe("the methods", () => {
  function world() {
    const { uow } = fresh();
    const env = { uow };
    const host = {
      kernel: { root: { get: () => undefined, tools: { list: () => TOOLS.map((one) => ({ id: one.name, entry: { access: one.access, description: "" }, owner: one.plugin })) } } },
      withEnv: async <T>(work: (env: unknown) => PromiseLike<T>): Promise<T> => await work(env),
    } as unknown as IHost;
    return { host, uow };
  }
  const code = (promise: Promise<unknown>) => promise.then(() => "none", (error: { code?: string }) => error.code);
  const caller = { id: "ann" } as never;

  test("an id is the slug of the name", () => {
    expect(toolGroupSlug("  My Browsing / Tools! ")).toBe("my-browsing-tools");
  });

  test("put creates a group, list shows it after the derived ones, and a second put with its id replaces it", async () => {
    const { host } = world();
    const made = await putToolGroup(host, { caller, name: "Web", members: ["browser_open", "browser_read"] });
    expect(made.group).toMatchObject({ id: "web", kind: "custom", memberCount: 2 });
    await putToolGroup(host, { caller, groupId: "web", name: "Web 2", members: ["bash"] });
    const { items } = await listToolGroups(host, { caller });
    expect(items.filter((group) => group.kind === "custom")).toMatchObject([{ id: "web", name: "Web 2", tools: ["bash"] }]);
    expect(items[0]!.kind).toBe("derived");
  });

  test("put refuses a derived id and a name another group holds", async () => {
    const { host } = world();
    expect(await code(putToolGroup(host, { caller, groupId: "mcp:docs", name: "X", members: [] }))).toBe(ToolGroupErrorCode.Derived);
    await putToolGroup(host, { caller, name: "Same", members: [] });
    expect(await code(putToolGroup(host, { caller, groupId: "other", name: "Same", members: [] }))).toBe(ToolGroupErrorCode.NameTaken);
  });

  test("delete removes a custom group, refuses a derived one, and says when there is none", async () => {
    const { host, uow } = world();
    await uow.toolGroups.put(newToolGroup({ id: "g", name: "G" }));
    expect(await deleteToolGroup(host, "g")).toEqual({ removed: true });
    expect(await code(deleteToolGroup(host, "g"))).toBe(ToolGroupErrorCode.NotFound);
    expect(await code(deleteToolGroup(host, "topic:files"))).toBe(ToolGroupErrorCode.Derived);
  });
});
