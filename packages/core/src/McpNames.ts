/** How a CLI names the tools of an MCP server: `mcp__<server>__<tool>`. The one place the prefix is spelled. */

/** The default MCP server name for agha's own host tools when served to external harnesses. */
export const AGHA_MCP_SERVER = "agha";

const PREFIX = "mcp__";
const SEPARATOR = "__";

/** The name a CLI gives `tool` of `server`. */
export function mcpToolName(server: string, tool: string): string {
  return `${PREFIX}${server}${SEPARATOR}${tool}`;
}

/** The prefix every tool of `server` has, for a `startsWith`. */
export function mcpServerPrefix(server: string): string {
  return `${PREFIX}${server}${SEPARATOR}`;
}

/** Whether `name` is the namespace of an MCP server (`mcp__<server>`), as Codex offers them. */
export function isMcpNamespace(name: string): boolean {
  return name.startsWith(PREFIX);
}

/** `tool` without `server`'s prefix, or `null` when it is not one of that server's tools. */
export function ownMcpTool(server: string, tool: string): string | null {
  const prefix = mcpServerPrefix(server);
  return tool.startsWith(prefix) ? tool.slice(prefix.length) : null;
}
