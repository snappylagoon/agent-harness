/**
 * What an MCP server is refused with (docs/MCP.md). The `mcp-servers` plugin, the host and the protocol share these words, so they are spelled once here.
 * Each is a row of the protocol's error table (`packages/protocol/src/wire/Errors.ts`).
 */
export const McpErrorCode = {
  /** No server of that id is declared. */
  NotFound: "mcp_server_not_found",
  /** A server of that id is already declared. */
  Exists: "mcp_server_exists",
  /** The id, the URL, a header or the command is not acceptable (a secret written as its value, a URL with credentials). */
  Invalid: "mcp_server_invalid",
  /** The deployment's policy, or the kind of server, does not allow it (a command from a person, plain http to another machine, a URL off the list). */
  Refused: "mcp_server_refused",
  /** The server was declared but could not be reached or did not answer. It stays declared, `failed`, with the reason. */
  ConnectFailed: "mcp_connect_failed",
  /** No `mcp-servers` plugin is mounted. */
  NotConfigured: "mcp_not_configured",
} as const;
export type McpErrorCode = (typeof McpErrorCode)[keyof typeof McpErrorCode];
