import { newId } from "@agent-harness/core";
import { DOCS_PATH, METHOD_LIST, SWAGGER_PATH, WireErrorCode } from "@agent-harness/protocol/transport";
import { toOpenApi } from "@agent-harness/protocol/generate";

import { baseHeaders, corsHeaders } from "./Rest";
import type { RestOptions } from "./Rest";

const escape = (value: string): string => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** Fixed documentation adapter: no host, plugin registry, credentials or external assets. */
export function handleDocumentation(request: Request, options: RestOptions): Response | null {
  const path = new URL(request.url).pathname;
  if (path !== SWAGGER_PATH && path !== DOCS_PATH) return null;
  const headers = baseHeaders(newId());
  for (const [key, value] of Object.entries(corsHeaders(request, options))) headers.set(key, value);
  if (request.method === "OPTIONS" && headers.has("Access-Control-Allow-Origin")) return new Response(null, { status: 204, headers });
  if (request.method !== "GET" && request.method !== "HEAD") {
    headers.set("Allow", "GET, HEAD");
    headers.set("Content-Type", "application/json");
    return new Response(JSON.stringify({ ok: false, error: { code: WireErrorCode.MethodNotAllowed, message: "documentation is read only", details: null } }), { status: 405, headers });
  }
  headers.set("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  headers.set("Content-Type", path === SWAGGER_PATH ? "application/json; charset=utf-8" : "text/html; charset=utf-8");
  if (request.method === "HEAD") return new Response(null, { headers });
  if (path === SWAGGER_PATH) return new Response(JSON.stringify(toOpenApi()), { headers });
  const rows = METHOD_LIST.flatMap((method) => method.rest === undefined ? [] : [method.rest, ...(method.rest.alt ?? [])].map((route) =>
    `<tr><td>${escape(method.method)}</td><td>${route.verb}</td><td><code>${escape(route.route)}</code></td><td>${escape(method.scope)}</td><td>${escape(method.summary)}</td></tr>`,
  )).join("\n");
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Agent Harness API</title><h1>Agent Harness API</h1><p><a href="${SWAGGER_PATH}">OpenAPI JSON</a>. REST uses bearer machine credentials and {ok,data} / {ok,error} envelopes. Resource policies still apply after scope admission.</p><table><thead><tr><th>Method</th><th>Verb</th><th>Path</th><th>Scope</th><th>Description</th></tr></thead><tbody>${rows}</tbody></table></html>`, { headers });
}
