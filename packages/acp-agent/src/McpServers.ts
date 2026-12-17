/**
 * The MCP servers an editor gives in `session/new` and `session/load` (ACP `mcpServers`), turned into the params of
 * `mcp.session_servers.attach`. Pure: the host makes the call.
 *  - stdio `{ name, command, args, env: [{ name, value }] }` becomes `{ name, command, args, env: { NAME: value } }`.
 *  - http `{ type: "http", name, url, headers: [{ name, value }] }` becomes `{ name, url, headers: { Name: value } }`.
 *  - sse is not supported (`mcpCapabilities.sse` is false): skipped, with a note that names the server and says why.
 * The env and header values are the editor's secrets: they go to the attach call and nowhere else (no note carries them).
 */
import { AcpMcpTransport } from "./Constants.ts";

export interface AttachServer {
  readonly name: string;
  readonly url?: string;
  readonly headers?: Record<string, string>;
  readonly command?: string;
  readonly args?: string[];
  readonly env?: Record<string, string>;
}

export interface McpServersToAttach {
  readonly servers: readonly AttachServer[];
  /** One line per server left out: its name and why (never a value). */
  readonly skipped: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** `[{ name, value }]` as a record; an entry without a text name or value is dropped. Undefined when nothing is left. */
function pairsOf(value: unknown): Record<string, string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const item of value) {
    if (isRecord(item) && typeof item.name === "string" && item.name !== "" && typeof item.value === "string") out[item.name] = item.value;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

export function mcpServersToAttach(mcpServers: unknown): McpServersToAttach {
  const servers: AttachServer[] = [];
  const skipped: string[] = [];
  if (!Array.isArray(mcpServers)) return { servers, skipped };
  for (const item of mcpServers) {
    if (!isRecord(item) || typeof item.name !== "string" || item.name === "") {
      skipped.push("a server with no name");
      continue;
    }
    const { name } = item;
    if (item.type === AcpMcpTransport.Sse) {
      skipped.push(`${name}: sse is not supported (use http or stdio)`);
    } else if (item.type === AcpMcpTransport.Http) {
      if (typeof item.url !== "string" || item.url === "") {
        skipped.push(`${name}: no url`);
        continue;
      }
      const headers = pairsOf(item.headers);
      servers.push({ name, url: item.url, ...(headers === undefined ? {} : { headers }) });
    } else if (item.type === undefined || item.type === AcpMcpTransport.Stdio) {
      if (typeof item.command !== "string" || item.command === "") {
        skipped.push(`${name}: no command`);
        continue;
      }
      const args = Array.isArray(item.args) ? item.args.filter((arg): arg is string => typeof arg === "string") : [];
      const env = pairsOf(item.env);
      servers.push({ name, command: item.command, args, ...(env === undefined ? {} : { env }) });
    } else {
      skipped.push(`${name}: unknown transport`);
    }
  }
  return { servers, skipped };
}
