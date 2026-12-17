import { describe, expect, it } from "bun:test";
import { mcpServersToAttach } from "../../packages/acp-agent/src";

describe("mcpServersToAttach", () => {
  it.each([
    ["stdio with env", [{ name: "fs", command: "npx", args: ["-y", "srv"], env: [{ name: "TOKEN", value: "s3" }] }], [{ name: "fs", command: "npx", args: ["-y", "srv"], env: { TOKEN: "s3" } }]],
    ["stdio typed, no env", [{ type: "stdio", name: "fs", command: "srv", args: [], env: [] }], [{ name: "fs", command: "srv", args: [] }]],
    ["http with headers", [{ type: "http", name: "web", url: "https://x.test/mcp", headers: [{ name: "Authorization", value: "Bearer k" }] }], [{ name: "web", url: "https://x.test/mcp", headers: { Authorization: "Bearer k" } }]],
    ["http, no headers", [{ type: "http", name: "web", url: "https://x.test/mcp", headers: [] }], [{ name: "web", url: "https://x.test/mcp" }]],
    ["an empty list", [], []],
    ["not a list", undefined, []],
  ])("%s", (_label, input, servers) => {
    const result = mcpServersToAttach(input);
    expect(result.servers).toEqual(servers as never);
    expect(result.skipped).toEqual([]);
  });

  it.each([
    ["sse", { type: "sse", name: "live", url: "https://x.test/sse", headers: [{ name: "K", value: "secret" }] }, "live: sse is not supported"],
    ["no name", { command: "srv", args: [], env: [] }, "a server with no name"],
    ["stdio with no command", { name: "a", args: [], env: [] }, "a: no command"],
    ["http with no url", { type: "http", name: "b", headers: [] }, "b: no url"],
    ["an unknown transport", { type: "ws", name: "c" }, "c: unknown transport"],
  ])("%s is skipped with a note that holds no value", (_label, item, note) => {
    const result = mcpServersToAttach([item, { name: "ok", command: "srv", args: [], env: [] }]);
    expect(result.servers.map((s) => s.name)).toEqual(["ok"]);
    expect(result.skipped).toEqual([expect.stringContaining(note)]);
    expect(result.skipped.join()).not.toContain("secret");
  });
});
