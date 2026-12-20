export const McpErrorCode = {
  NotFound: "mcp_server_not_found",
  Exists: "mcp_server_exists",
  Invalid: "mcp_server_invalid",
  Refused: "mcp_server_refused",
  ConnectFailed: "mcp_connect_failed",
  NotConfigured: "mcp_not_configured",
} as const;
export type McpErrorCode = (typeof McpErrorCode)[keyof typeof McpErrorCode];
