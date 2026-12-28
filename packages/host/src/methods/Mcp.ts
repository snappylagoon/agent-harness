import { AiErrorCode, McpErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import type { McpLoading } from "@agent-harness/core";
import type { IVersionApplier } from "@agent-harness/kernel";
import type { McpServerView } from "@agent-harness/plugin-mcp";
import { SessionConflict, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";

import type { HostMcp } from "../HostMcp";
import type { IHost } from "../Host";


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

async function translated<T>(host: IHost, work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const refusal = host.mcp.errorOf(error);
    if (refusal !== null) {
      switch (refusal.code) {
        case McpErrorCode.NotFound:
          throw new SessionNotFound(refusal.code, refusal.message);
        case McpErrorCode.Exists:
          throw new SessionConflict(refusal.code, refusal.message);
        default:
          throw new SessionRefused(refusal.code, refusal.message);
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
  return await translated(host, async () => {
    try {
      return await service.connect({ id: input.serverId, ...(input.url === undefined ? {} : { url: input.url }), ...(input.headers === undefined ? {} : { headers: input.headers }), ...(input.trustAnnotations === undefined ? {} : { trustAnnotations: input.trustAnnotations }) });
    } catch (error) {
      const refusal = host.mcp.errorOf(error);
      if (refusal !== null && refusal.code === McpErrorCode.ConnectFailed) {
        throw new SessionRefused(refusal.code, refusal.message);
      }
      throw error;
    }
  });
}

export async function disconnectMcpServer(host: IHost, serverId: string): Promise<McpServerListed> {
  const service = serviceOf(host);
  return await translated(host, () => service.disconnect(serverId));
}

export async function setMcpServerLoading(host: IHost, serverId: string, loading: McpLoading): Promise<McpServerListed> {
  const service = serviceOf(host);
  return await translated(host, () => service.setLoading(serverId, loading));
}

export async function removeMcpServer(host: IHost, serverId: string): Promise<{ readonly version: number | null }> {
  const service = serviceOf(host);
  return await translated(host, () => service.remove(serverId));
}

export const mcpVersionRegistration = (host: IHost): { readonly applier: IVersionApplier; readonly scrub: HostMcp["scrubSnapshot"] } => ({ applier: mcpApplier(host), scrub: host.mcp.scrubSnapshot });

const unsupported = (message: string): SessionRefused => new SessionRefused(AiErrorCode.VersionKindUnsupported, message);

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
      const actor = { source: host.mcp.versionSource.Restore, record: false } as const;
      await translated(host, async () => {
        const origin = typeof content["origin"] === "string" ? content["origin"] : null;
        if (!service.servers.has(id)) {
          if (origin !== host.mcp.origin.User || typeof content["target"] !== "string") {
            throw unsupported(`${id} was declared in the plugins file or a bundle: it is not re-declared from history`);
          }
          const headers = content["headers"] as Record<string, string>;
          await service.connect({ id, url: content["target"], headers, trustAnnotations: content["trustAnnotations"] === true }, actor);
          return;
        }
        if (service.servers.specOf(id).origin !== origin) {
          throw host.mcp.serverError(McpErrorCode.Exists, `${id} is declared now by another origin: remove it first`);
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

export async function attachSessionMcpServers(host: IHost, input: { readonly caller: AiCaller; readonly sessionId: string; readonly servers: readonly SessionMcpServerInput[] }): Promise<{ readonly items: readonly McpServerListed[] }> {
  const service = serviceOf(host);
  await host.getSession({ caller: input.caller, sessionId: input.sessionId });
  return { items: await translated(host, () => service.attachSession(input.sessionId, input.servers)) };
}

export async function detachSessionMcpServers(host: IHost, input: { readonly caller: AiCaller; readonly sessionId: string }): Promise<{ readonly removed: readonly string[] }> {
  const service = serviceOf(host);
  await host.getSession({ caller: input.caller, sessionId: input.sessionId });
  return { removed: await translated(host, () => service.detachSession(input.sessionId)) };
}
