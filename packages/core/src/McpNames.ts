
export const AGHA_MCP_SERVER = "agha";

const PREFIX = "mcp__";
const SEPARATOR = "__";

export function mcpToolName(server: string, tool: string): string {
  return `${PREFIX}${server}${SEPARATOR}${tool}`;
}

export function mcpServerPrefix(server: string): string {
  return `${PREFIX}${server}${SEPARATOR}`;
}

export function isMcpNamespace(name: string): boolean {
  return name.startsWith(PREFIX);
}

export function ownMcpTool(server: string, tool: string): string | null {
  const prefix = mcpServerPrefix(server);
  return tool.startsWith(prefix) ? tool.slice(prefix.length) : null;
}
