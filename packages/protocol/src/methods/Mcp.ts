import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";

const str = z.string();

/** The words of `McpLoading` of core. */
const Loading = z.enum(["always", "on_demand"]);

/** One tool an MCP server put in the registry. */
const McpToolView = z.object({
  name: str.meta({ description: "The name in the `tools` registry: `<server>___<tool>`" }),
  description: str,
  access: str.meta({ description: "`read`, `write` or `unknown`: a tool is `read` only when its server says so and is trusted" }),
});

/** One MCP server: where it points, whether it is connected, and its tools. Never a header, a variable or a token. */
export const McpServerView = z.object({
  id: str,
  transport: z.enum(["http", "stdio"]),
  target: str.meta({ description: "The URL without credentials or query, or the command" }),
  origin: str.meta({ description: "`config` (the plugins file), `user` (connected by a person), `bundle:<name>` or `session:<id>` (given by a client for one session)" }),
  status: z.enum(["disabled", "idle", "connecting", "connected", "failed"]),
  enabled: z.boolean(),
  loading: Loading.meta({ description: "How its tools reach the model: `always` in every request, `on_demand` (the default) only once the model loaded them with `load_tools`" }),
  error: str.nullable().meta({ description: "Why a `failed` server did not connect" }),
  tools: z.array(McpToolView),
  connected_at: str.nullable(),
});

const serverId = str.regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, "lowercase words joined by single hyphens").meta({ description: "The server's id: its tools are `<id>___<tool>`" });

/** One server a client attaches to a session. Values the client gives (headers, env) are held for the session and never shown: a view carries only the target. */
const SessionServer = z.strictObject({
  name: str.min(1).meta({ description: "The client's name for it; the id becomes `acp-<short session id>-<name>`" }),
  url: str.optional().meta({ description: "An http server" }),
  headers: z.record(str, str).optional().meta({ description: "Header name to value, held for this session only" }),
  command: str.optional().meta({ description: "A stdio server: the executable" }),
  args: z.array(str).optional(),
  env: z.record(str, str).optional().meta({ description: "Environment name to value, held for this session only" }),
  cwd: str.optional(),
});

export const mcp = methodsOf([
  defineMethod({
    method: "mcp.servers.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/mcp/servers`, status: 200 },
    summary: "The MCP servers declared (the plugins file, a person, a bundle) with their state and tools",
    params: z.strictObject({}),
    result: page(McpServerView),
    errors: ["mcp_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "mcp.servers.connect",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/mcp/servers`, status: 200 },
    summary: "Connect an MCP server: a declared one by its id, or a new http server by URL (a secret header is a reference, never the value)",
    params: z.strictObject({
      server_id: serverId,
      url: str.optional().meta({ description: "Needed for a server that is not declared yet" }),
      headers: z.record(str, str).optional().meta({ description: "Header name to value; a header that carries a secret is a reference (`secret:env:NAME`)" }),
      trust_annotations: z.boolean().default(false).meta({ description: "Let a tool the server marks read-only run unasked" }),
    }),
    result: McpServerView,
    errors: ["mcp_not_configured", "mcp_server_invalid", "mcp_server_refused", "mcp_connect_failed"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "mcp.servers.disconnect",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/mcp/servers/{server_id}/disconnect`, status: 200 },
    summary: "Disconnect an MCP server: its tools leave the registry; it stays declared",
    params: z.strictObject({ server_id: serverId }),
    result: McpServerView,
    errors: ["mcp_not_configured", "mcp_server_not_found"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "mcp.servers.set_loading",
    transport: "rest",
    rest: { verb: "PATCH", route: `${HARNESS_PREFIX}/mcp/servers/{server_id}`, status: 200 },
    summary: "Change how an MCP server's tools reach the model: always sent, or loaded on demand; kept across restarts and in force from the next turn",
    params: z.strictObject({ server_id: serverId, loading: Loading }),
    result: McpServerView,
    errors: ["mcp_not_configured", "mcp_server_not_found"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "mcp.servers.remove",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/mcp/servers/{server_id}`, status: 200 },
    summary: "Forget an MCP server a person connected (one of the plugins file or a bundle is disconnected, not removed)",
    params: z.strictObject({ server_id: serverId }),
    result: z.object({ version: z.number().int().nullable().meta({ description: "The tombstone version that makes the server restorable; null when no history is kept" }) }),
    errors: ["mcp_not_configured", "mcp_server_not_found", "mcp_server_refused", "version_record_failed"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "mcp.session_servers.attach",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/sessions/{session_id}/mcp-servers`, status: 200 },
    summary: "Attach MCP servers to one session (a client's own, an editor over ACP): declared and connected for that session only, never kept, removed on detach or when the session is deleted",
    params: z.strictObject({
      session_id: str,
      servers: z.array(SessionServer).max(16).meta({ description: "Each server has exactly one transport: `url` (http) or `command` (stdio)" }),
    }),
    result: page(McpServerView),
    errors: ["mcp_not_configured", "mcp_server_invalid", "mcp_server_exists", "session_not_found"],
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "mcp.session_servers.detach",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/sessions/{session_id}/mcp-servers`, status: 200 },
    summary: "Disconnect and forget every MCP server attached to one session",
    params: z.strictObject({ session_id: str }),
    result: z.object({ removed: z.array(str).meta({ description: "The ids of the servers removed; none when the session had none" }) }),
    errors: ["mcp_not_configured", "session_not_found"],
    scope: Scope.SessionsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
