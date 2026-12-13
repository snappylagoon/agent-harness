import { newId } from "@agent-harness/core";
import { HOOKS_PREFIX, WireErrorCode } from "@agent-harness/protocol";
import { INBOUND_MAX_BODY_BYTES, InboundHeader, InboundOutcome } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

import { ApiError } from "./Errors";
import { baseHeaders, errorResponse } from "./Rest";

// Inbound webhooks: `POST /api/v1/hooks/<name>`. The one route that takes no bearer token: the Standard Webhooks signature of the body is the
// authentication (checked by the host), and the body is read as raw bytes under a hard cap before anything else happens.

const ROUTE = new RegExp(`^${HOOKS_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([^/]+)$`);

/** The name of an inbound hook in a path, or null when the path is not a hook's. */
export function hookName(path: string): string | null {
  const match = ROUTE.exec(path);
  if (match === null) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

export const isHookPath = (path: string): boolean => path === HOOKS_PREFIX || path.startsWith(`${HOOKS_PREFIX}/`);

/** The body's bytes, or null once it is past `limit` however it announces its length (the read stops there). */
async function readCapped(request: Request, limit: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) {
    return null;
  }
  if (request.body === null) {
    return new Uint8Array();
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

const MESSAGES: Record<string, string> = {
  [InboundOutcome.NotFound]: "no such hook",
  [InboundOutcome.TooLarge]: `the body is larger than ${INBOUND_MAX_BODY_BYTES} bytes`,
  [InboundOutcome.Unauthorized]: "the signature, the timestamp or the headers are not valid",
  [InboundOutcome.Repeated]: "this webhook-id was delivered already",
};

/** Answer one delivery; `ok: true` with 202 when the event was published, else the status the host named. */
export async function handleHook(request: Request, host: IHost, closing: () => boolean): Promise<Response> {
  const requestId = request.headers.get("x-request-id") ?? newId();
  const name = hookName(new URL(request.url).pathname);
  if (name === null) {
    return errorResponse(new ApiError(WireErrorCode.MethodNotFound, `no route ${request.method} ${new URL(request.url).pathname}`), requestId);
  }
  if (request.method !== "POST") {
    return errorResponse(new ApiError(WireErrorCode.MethodNotAllowed, `${request.method} is not allowed here`, { allowed: ["POST"] }), requestId, { Allow: "POST" });
  }
  try {
    if (closing()) {
      throw new ApiError(WireErrorCode.ShuttingDown, "the server is stopping");
    }
    const body = await readCapped(request, INBOUND_MAX_BODY_BYTES);
    if (body === null) {
      return refusal(413, InboundOutcome.TooLarge, requestId);
    }
    const headers = {
      [InboundHeader.Id]: request.headers.get(InboundHeader.Id) ?? undefined,
      [InboundHeader.Timestamp]: request.headers.get(InboundHeader.Timestamp) ?? undefined,
      [InboundHeader.Signature]: request.headers.get(InboundHeader.Signature) ?? undefined,
    };
    const answer = await host.receiveWebhook({ name, headers, body });
    if (answer.status === 202) {
      return ok(requestId);
    }
    return refusal(answer.status, answer.outcome, requestId);
  } catch (error) {
    return errorResponse(error, requestId);
  }
}

function ok(requestId: string): Response {
  const headers = baseHeaders(requestId);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ ok: true }), { status: 202, headers });
}

function refusal(status: number, outcome: string, requestId: string): Response {
  const headers = baseHeaders(requestId);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ ok: false, error: { code: outcome, message: MESSAGES[outcome] ?? "refused" } }), { status, headers });
}
