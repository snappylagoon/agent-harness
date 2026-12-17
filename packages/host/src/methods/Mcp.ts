import { AiErrorCode, McpErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import type { McpLoading } from "@agent-harness/core";
import type { IVersionApplier } from "@agent-harness/kernel";
import { McpOrigin, McpServerError, McpVersionSource, scrubMcpSnapshot } from "@agent-harness/plugin-mcp";
import type { McpServerView } from "@agent-harness/plugin-mcp";
import { SessionConflict, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";

/**
 * The host's MCP methods (docs/MCP.md): what the settings screen lists and does. The state is the `mcp` service of the `mcp-servers` plugin; these only
 * carry it to the caller and turn its refusals into the errors a client reads (`McpErrorCode`). With no `mcp-servers` row mounted they are refused `mcp_not_configured`.
 */

export type McpServerListed = McpServerView;

export type ConnectMcpInput = {
  readonly serverId: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly trustAnnotations?: boolean;
};

function serviceOf(host: IHost): NonNullable<IHost["kernel"]["root"]["mcp"]> {
  const service = host.kernel.root.get("mcp");
  if (service === undefined) {
    throw new SessionRefused(McpErrorCode.NotConfigured, "no MCP server plugin is mounted: add an `mcp-servers` row to the plugins file");
  }
  return service;
}

/** A refusal of the manager as the error a client reads. */
async function translated<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof McpServerError) {
      switch (error.code) {
        case McpErrorCode.NotFound:
          throw new SessionNotFound(error.code, error.message);
        case McpErrorCode.Exists:
          throw new SessionConflict(error.code, error.message);
        default:
          throw new SessionRefused(error.code, error.message);
      }
    }
    throw error;
  }
}

export function listMcpServers(host: IHost): { readonly items: readonly McpServerListed[] } {
  return { items: serviceOf(host).servers.list() };
}

export async function connectMcpServer(host: IHost, input: ConnectMcpInput): Promise<McpServerListed> {
  const service = serviceOf(host);
  return await translated(async () => {
    try {
      return await service.connect({ id: input.serverId, ...(input.url === undefined ? {} : { url: input.url }), ...(input.headers === undefined ? {} : { headers: input.headers }), ...(input.trustAnnotations === undefined ? {} : { trustAnnotations: input.trustAnnotations }) });
    } catch (error) {
      // a server that could not connect is declared and `failed`: the person is told why, and the list shows it
      if (error instanceof McpServerError && error.code === McpErrorCode.ConnectFailed) {
        throw new SessionRefused(error.code, error.message);
      }
      throw error;
    }
  });
}

export async function disconnectMcpServer(host: IHost, serverId: string): Promise<McpServerListed> {
  const service = serviceOf(host);
  return await translated(() => service.disconnect(serverId));
}

export async function setMcpServerLoading(host: IHost, serverId: string, loading: McpLoading): Promise<McpServerListed> {
  const service = serviceOf(host);
  return await translated(() => service.setLoading(serverId, loading));
}

/**
 * `mcp.servers.remove`: the history records first (the current content, then a tombstone), so the server can be re-declared. A store that is kept and fails
 * refuses the remove (`version_record_failed`) and the server stays; a host with no store removes and answers `version` null.
 */
export async function removeMcpServer(host: IHost, serverId: string): Promise<{ readonly version: number | null }> {
  const service = serviceOf(host);
  return await translated(() => service.remove(serverId));
}

/** The registration of the kind `mcp_server` in the history: its scrub and its applier. */
export const mcpVersionRegistration = (host: IHost): { readonly applier: IVersionApplier; readonly scrub: typeof scrubMcpSnapshot } => ({ applier: mcpApplier(host), scrub: scrubMcpSnapshot });

const unsupported = (message: string): SessionRefused => new SessionRefused(AiErrorCode.VersionKindUnsupported, message);

/**
 * The applier of the history of the MCP servers (kind `mcp_server`, key `<id>`). A restore never edits a spec (there is no `mcp.servers.update`): it applies
 * `enabled` and `loading` to a server that exists now, of any origin, through the service's own methods, and it re-declares a REMOVED http server of a person
 * from its snapshot (the connect path: the policy and the checks run again). A command (stdio) snapshot is view and diff only, because a command is added only
 * on a person's approval (`mcp_install`); a snapshot with a redacted value is refused by the history before it gets here. The history records the restore
 * itself, so the service is called with `record: false`.
 */
export function mcpApplier(host: IHost): IVersionApplier {
  return {
    async apply(id, content): Promise<void> {
      const service = serviceOf(host);
      if (content === null) {
        throw unsupported("a removed MCP server is restored from a snapshot, not from its removal");
      }
      if (content["kind"] !== "http") {
        throw unsupported(`${id} is started by a command: a command is added only when a person approves it (mcp_install), so this version is for viewing and comparing`);
      }
      const actor = { source: McpVersionSource.Restore, record: false } as const;
      await translated(async () => {
        const origin = typeof content["origin"] === "string" ? content["origin"] : null;
        if (!service.servers.has(id)) {
          if (origin !== McpOrigin.User || typeof content["target"] !== "string") {
            throw unsupported(`${id} was declared in the plugins file or a bundle: it is not re-declared from history`);
          }
          const headers = content["headers"] as Record<string, string>;
          await service.connect({ id, url: content["target"], headers, trustAnnotations: content["trustAnnotations"] === true }, actor);
          return;
        }
        if (service.servers.specOf(id).origin !== origin) {
          throw new McpServerError(McpErrorCode.Exists, `${id} is declared now by another origin: remove it first`);
        }
        const loading = content["loading"];
        if ((loading === "always" || loading === "on_demand") && service.servers.list().find((one) => one.id === id)?.loading !== loading) {
          await service.setLoading(id, loading, actor);
        }
        if (typeof content["enabled"] === "boolean" && service.servers.specOf(id).enabled !== content["enabled"]) {
          await (content["enabled"] ? service.connect({ id }, actor) : service.disconnect(id, actor));
        }
      });
    },
  };
}

export type SessionMcpServerInput = {
  readonly name: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
};

/**
 * `mcp.session_servers.attach`: the servers a client gives for one session (docs/MCP.md "Session servers"), declared and connected for that session only. The caller needs
 * `admin` on the session (`session_not_found` otherwise, as for any session call). A server that does not connect is returned `failed`; the attach does not fail.
 */
export async function attachSessionMcpServers(host: IHost, input: { readonly caller: AiCaller; readonly sessionId: string; readonly servers: readonly SessionMcpServerInput[] }): Promise<{ readonly items: readonly McpServerListed[] }> {
  const service = serviceOf(host);
  await host.getSession({ caller: input.caller, sessionId: input.sessionId });
  return { items: await translated(() => service.attachSession(input.sessionId, input.servers)) };
}

/** `mcp.session_servers.detach`: disconnect and forget every server of the session. */
export async function detachSessionMcpServers(host: IHost, input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<{ readonly removed: readonly string[] }> {
  const service = serviceOf(host);
  await host.getSession({ caller: input.caller, sessionId: input.sessionId });
  return { removed: await translated(() => service.detachSession(input.sessionId)) };
}
