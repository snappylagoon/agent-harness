import { MCP_LOADING, REDACTED, scrubMcpEnvValue, scrubMcpHeaders, scrubText, scrubUrl } from "@agent-harness/core";
import type { VersionSource } from "@agent-harness/core";

import type { McpServerSpec } from "./Manager";

/**
 * What the version history keeps of an MCP server (docs/MCP.md, "History"): the spec of a server a person connected and its overlay (`enabled`, `loading`),
 * scrubbed. A header or env value stays only when it is a secret reference (`secret:<scheme>:<name>`) or the header is on the non-secret allowlist
 * (`MCP_HEADER_ALLOWLIST`); every other value is `<redacted>` and the snapshot is flagged `redacted` (view and diff only). The URL has no userinfo, query or fragment.
 */

/** The kind of the history (`DocumentKind`) and where an MCP version comes from (`VersionSource`). One definition here. */
export const MCP_VERSION_KIND = "mcp_server";
export const McpVersionSource = { Api: "api", Tool: "tool", Restore: "restore" } as const satisfies Record<string, VersionSource>;

/** Who did a change and whether it is recorded: a restore applies through the service with `record: false` (the history records the restore itself). */
export type McpActor = { readonly source?: VersionSource; readonly author?: string | null; readonly record?: false };

export type McpSnapshot = Record<string, unknown>;

const recordOf = (value: unknown): Record<string, string> =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, one]) => [name, String(one)])) : {};

/**
 * The scrub of the kind (`versions.register("mcp_server", { scrub })`): applied again to a snapshot that is already scrubbed it changes nothing, and
 * a content that carries a literal value in a header, an env or the URL never reaches the store.
 */
export function scrubMcpSnapshot(content: Readonly<Record<string, unknown>>): { readonly content: Record<string, unknown>; readonly redacted: boolean } {
  const headers = scrubMcpHeaders(recordOf(content["headers"]));
  const env: Record<string, string> = {};
  let redacted = headers.redacted || content["stripped"] === true;
  for (const [name, value] of Object.entries(recordOf(content["env"]))) {
    const one = scrubMcpEnvValue(value);
    env[name] = one.text;
    redacted ||= one.redacted;
  }
  const target = typeof content["target"] === "string" ? content["target"] : "";
  const clean = content["kind"] === "http" ? scrubUrl(target) : scrubText(target);
  redacted ||= clean.redacted;
  const references = [...Object.values(headers.headers), ...Object.values(env)].filter((value) => value !== REDACTED && /secret:/.test(value));
  return {
    content: { ...content, target: clean.text, headers: headers.headers, env, headerNames: Object.keys(headers.headers), envNames: Object.keys(env), secretRefs: [...new Set(references)].sort() },
    redacted,
  };
}

/** The snapshot of a spec, scrubbed. `stripped` says the URL carried userinfo, a query or a fragment that is not kept (so the snapshot cannot re-declare the server). */
export function mcpSnapshotOf(spec: McpServerSpec): McpSnapshot {
  const http = spec.transport.kind === "http";
  const raw = spec.transport.kind === "http" ? spec.transport.url : spec.transport.command.join(" ");
  const base: McpSnapshot = {
    kind: spec.transport.kind,
    target: raw,
    stripped: http && scrubUrl(raw).redacted,
    headers: spec.transport.kind === "http" ? { ...spec.transport.headers } : {},
    env: spec.transport.kind === "stdio" ? { ...spec.transport.env } : {},
    enabled: spec.enabled,
    loading: spec.loading ?? MCP_LOADING.OnDemand,
    trustAnnotations: spec.trustAnnotations,
    timeoutSeconds: spec.timeoutSeconds ?? null,
    origin: spec.origin,
  };
  return scrubMcpSnapshot(base).content;
}
