import { McpOrigin, McpServerError, McpStatus, McpVersionSource, scrubMcpSnapshot } from "@agent-harness/plugin-mcp";

import type { HostMcp } from "./HostMcp";

/** The host composition root wiring the concrete MCP plugin values and errors into HostMcp. */
export const hostMcp = {
  status: McpStatus,
  origin: McpOrigin,
  versionSource: McpVersionSource,
  scrubSnapshot: scrubMcpSnapshot,
  serverError: (code, message) => new McpServerError(code, message),
  errorOf: (error) => (error instanceof McpServerError ? { code: error.code, message: error.message } : null),
} satisfies HostMcp;
