import type * as Mcp from "@agent-harness/plugin-mcp";

/** Narrow host-owned capability over the MCP plugin's status, origin and history values. */
export type HostMcp = {
  readonly status: typeof Mcp.McpStatus;
  readonly origin: typeof Mcp.McpOrigin;
  readonly versionSource: typeof Mcp.McpVersionSource;
  readonly scrubSnapshot: typeof Mcp.scrubMcpSnapshot;
  readonly serverError: (code: ConstructorParameters<typeof Mcp.McpServerError>[0], message: string) => Mcp.McpServerError;
  readonly errorOf: (error: unknown) => { readonly code: string; readonly message: string } | null;
};
