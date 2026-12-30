import { newId } from "@agent-harness/core";
import { HEADER_IDEMPOTENCY_KEY, HEADER_PROTOCOL_VERSION, HEADER_REQUEST_ID, METHOD_LIST, PROTOCOL_VERSION, Scope, WireErrorCode, restHasJsonBody, versionsMeet } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";
import type { IHost } from "@agent-harness/host";

import { authenticate, bearerToken } from "./Auth";
import type { ApiCaller } from "./Auth";
import type { ByteRange, Download } from "./Context";
import type { Dispatcher } from "./Dispatcher";
import { coerceQuery, paramNames } from "./Encode";
import { ApiError, describeError } from "./Errors";
import type { ErrorResult } from "./Errors";


export type RequestLog = {
  readonly at: string;
  readonly requestId: string;
  readonly method: string | null;
  readonly status: number;
  readonly ms: number;
  readonly callerId: string | null;
};

export type RestOptions = {
  readonly jsonBytes: number;
  readonly uploadBytes: number;
  readonly corsOrigins: readonly string[];
  readonly log?: (entry: RequestLog) => void;
};

export type RestDeps = {
  readonly host: IHost;
  readonly dispatch: Dispatcher;
  readonly options: RestOptions;
  readonly closing: () => boolean;
  readonly peer: (request: Request) => string | null;
};

export type Route = {
  readonly method: MethodDef;
  readonly verb: string;
  readonly pattern: RegExp;
  readonly names: readonly string[];
  readonly dynamic: number;
};

export const compile = (method: MethodDef, verb: string, route: string): Route => {
  const names: string[] = [];
  const source = route
    .split("/")
    .map((segment) => {
      const match = /^\{([a-z_]+)\}$/.exec(segment);
      if (match === null) {
        return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }
      names.push(match[1]!);
      return "([^/]+)";
    })
    .join("/");
  return { method, verb, pattern: new RegExp(`^${source}$`), names, dynamic: names.length };
};

export const ROUTES: readonly Route[] = METHOD_LIST.flatMap((method) =>
  method.rest === undefined ? [] : [compile(method, method.rest.verb, method.rest.route), ...(method.rest.alt ?? []).map((alt) => compile(method, alt.verb, alt.route))],
).sort((a, b) => a.dynamic - b.dynamic);

export const REQUEST_ID = /^[A-Za-z0-9._-]{1,100}$/;

export function baseHeaders(requestId: string): Headers {
  return new Headers({
    [HEADER_PROTOCOL_VERSION]: String(PROTOCOL_VERSION),
    [HEADER_REQUEST_ID]: requestId,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
}

export function errorResponse(error: unknown, requestId: string, extra: Record<string, string> = {}): Response {
  return failureResponse(describeError(error), requestId, extra);
}

export function failureResponse({ status, error: body }: ErrorResult, requestId: string, extra: Record<string, string> = {}): Response {
  const headers = baseHeaders(requestId);
  for (const [name, value] of Object.entries(extra)) {
    headers.set(name, value);
  }
  if (body.code === WireErrorCode.RangeNotSatisfiable && typeof body.details?.["size"] === "number") {
    headers.set("Content-Range", `bytes */${body.details["size"]}`);
  }
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ ok: false, error: body }), { status, headers });
}

const RECORD_METHODS: ReadonlySet<string> = new Set(["plugin_data.get", "plugin_data.create", "plugin_data.update"]);
const IF_MATCH_METHOD = "plugin_data.update";

export function versionOfIfMatch(value: string): number {
  const version = Number(value.trim().replace(/^W\//, "").replace(/^"(.*)"$/, "$1"));
  if (!Number.isInteger(version) || version < 1) {
    throw new ApiError(WireErrorCode.InvalidParams, 'If-Match must be the record version, as in "3"');
  }
  return version;
}

export function jsonResponse(data: unknown, status: number, requestId: string, method?: string): Response {
  const headers = baseHeaders(requestId);
  const version = method !== undefined && RECORD_METHODS.has(method) ? (data as { version?: unknown } | null)?.version : undefined;
  if (typeof version === "number") {
    headers.set("ETag", `"${version}"`);
  }
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ ok: true, data }), { status, headers });
}

async function readLimited(request: Request, limit: number): Promise<string> {
  const announced = Number(request.headers.get("content-length") ?? 0);
  if (announced > limit) {
    throw new ApiError(WireErrorCode.PayloadTooLarge, `the body is larger than ${limit} bytes`, { limit });
  }
  if (request.body === null) {
    return "";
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
      throw new ApiError(WireErrorCode.PayloadTooLarge, `the body is larger than ${limit} bytes`, { limit });
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function jsonBody(request: Request, limit: number): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type");
  if (type !== null && !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(type.trim())) {
    throw new ApiError(WireErrorCode.UnsupportedMediaType, "the body must be application/json", { got: type });
  }
  const text = await readLimited(request, limit);
  if (text.trim() === "") {
    return {};
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(WireErrorCode.InvalidParams, "the body is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError(WireErrorCode.InvalidParams, "the body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

export function parseRange(header: string | null): ByteRange | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec((header ?? "").trim());
  if (match === null || (match[1] === "" && match[2] === "")) {
    return undefined;
  }
  if (match[1] === "") {
    return { suffix: Number(match[2]) };
  }
  return match[2] === "" ? { start: Number(match[1]) } : { start: Number(match[1]), end: Number(match[2]) };
}

const rfc5987 = (text: string): string => encodeURIComponent(text).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

function downloadResponse(download: Download, requestId: string): Response {
  const headers = baseHeaders(requestId);
  let type = "application/octet-stream";
  try {
    new Headers({ "Content-Type": download.mediaType });
    type = download.mediaType;
  } catch {
  }
  headers.set("Content-Type", type);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Disposition", `attachment; filename*=UTF-8''${rfc5987(download.name)}`);
  headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
  if (download.range === null) {
    headers.set("Content-Length", String(download.size));
    return new Response(download.stream, { status: 200, headers });
  }
  headers.set("Content-Length", String(download.range.end - download.range.start + 1));
  headers.set("Content-Range", `bytes ${download.range.start}-${download.range.end}/${download.size}`);
  return new Response(download.stream, { status: 206, headers });
}

function linesResponse(lines: AsyncGenerator<unknown, void, undefined>, requestId: string): Response {
  const headers = baseHeaders(requestId);
  headers.set("Content-Type", "application/x-ndjson");
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await lines.next();
        if (next.done === true) {
          controller.close();
        } else {
          controller.enqueue(encoder.encode(`${JSON.stringify(next.value)}
`));
        }
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await lines.return(undefined).catch(() => undefined);
    },
  });
  return new Response(body, { status: 200, headers });
}

export function corsHeaders(request: Request, options: RestOptions): Record<string, string> {
  const origin = request.headers.get("origin");
  if (origin === null || !options.corsOrigins.includes(origin)) {
    return {};
  }
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": `Authorization, Content-Type, ${HEADER_IDEMPOTENCY_KEY}, ${HEADER_PROTOCOL_VERSION}, ${HEADER_REQUEST_ID}, Range, If-Match`,
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Expose-Headers": `${HEADER_PROTOCOL_VERSION}, ${HEADER_REQUEST_ID}, Content-Range, ETag`,
    Vary: "Origin",
  };
}

function matchRoute(path: string, verb: string): { readonly route: Route; readonly path: Record<string, string> } | { readonly allowed: string[] } | null {
  const allowed = new Set<string>();
  for (const route of ROUTES) {
    const match = route.pattern.exec(path);
    if (match === null) {
      continue;
    }
    if (route.verb === verb) {
      const values: Record<string, string> = {};
      for (const [index, name] of route.names.entries()) {
        try {
          values[name] = decodeURIComponent(match[index + 1]!);
        } catch {
          throw new ApiError(WireErrorCode.InvalidParams, `the path parameter ${name} is not valid`);
        }
      }
      return { route, path: values };
    }
    allowed.add(route.verb);
  }
  return allowed.size === 0 ? null : { allowed: [...allowed] };
}

export const isCataloguePath = (path: string): boolean => ROUTES.some((route) => route.pattern.test(path));

export async function handleRest(request: Request, deps: RestDeps): Promise<Response> {
  const started = performance.now();
  const supplied = request.headers.get(HEADER_REQUEST_ID);
  const requestId = supplied !== null && REQUEST_ID.test(supplied) ? supplied : newId();
  const cors = corsHeaders(request, deps.options);
  let logged: { method: string | null; callerId: string | null } = { method: null, callerId: null };
  const finish = (response: Response): Response => {
    for (const [name, value] of Object.entries(cors)) {
      response.headers.set(name, value);
    }
    deps.options.log?.({ at: new Date().toISOString(), requestId, method: logged.method, status: response.status, ms: Math.round(performance.now() - started), callerId: logged.callerId });
    return response;
  };
  try {
    const url = new URL(request.url);
    if (request.method === "OPTIONS" && Object.keys(cors).length > 0) {
      return finish(new Response(null, { status: 204, headers: baseHeaders(requestId) }));
    }
    const found = matchRoute(url.pathname, request.method);
    if (found === null) {
      throw new ApiError(WireErrorCode.MethodNotFound, `no route ${request.method} ${url.pathname}`);
    }
    if ("allowed" in found) {
      return finish(errorResponse(new ApiError(WireErrorCode.MethodNotAllowed, `${request.method} is not allowed here`, { allowed: found.allowed }), requestId, { Allow: found.allowed.join(", ") }));
    }
    const { method } = found.route;
    logged = { method: method.method, callerId: null };

    const asked = request.headers.get(HEADER_PROTOCOL_VERSION);
    if (asked !== null && !(Number.isInteger(Number(asked)) && versionsMeet({ min: Number(asked), max: Number(asked) }))) {
      throw new ApiError(WireErrorCode.ProtocolVersionUnsupported, `this server speaks protocol versions ${PROTOCOL_VERSION} to ${PROTOCOL_VERSION}`, { asked });
    }

    let caller: ApiCaller | null = null;
    if (method.scope !== Scope.Public) {
      if (deps.closing()) {
        throw new ApiError(WireErrorCode.ShuttingDown, "the server is stopping");
      }
      caller = await authenticate(deps.host, bearerToken(request.headers.get("authorization")), deps.peer(request));
      logged = { method: method.method, callerId: caller.caller.id };
    }

    const raw = method.rest?.body === "raw";
    const query = coerceQuery(method.params, url.searchParams);
    const body = method.rest !== undefined && !raw && restHasJsonBody(request.method) ? await jsonBody(request, deps.options.jsonBytes) : {};
    const params: Record<string, unknown> = { ...query, ...body, ...found.path };
    const key = request.headers.get(HEADER_IDEMPOTENCY_KEY);
    if (key !== null && paramNames(method.params).includes("idempotency_key")) {
      if (params["idempotency_key"] !== undefined && params["idempotency_key"] !== key) {
        throw new ApiError(WireErrorCode.InvalidParams, `${HEADER_IDEMPOTENCY_KEY} and idempotency_key differ`);
      }
      params["idempotency_key"] = key;
    }

    const ifMatch = request.headers.get("if-match");
    if (ifMatch !== null && method.method === IF_MATCH_METHOD) {
      const version = versionOfIfMatch(ifMatch);
      if (params["version"] !== undefined && params["version"] !== version) {
        throw new ApiError(WireErrorCode.InvalidParams, "If-Match and version differ");
      }
      params["version"] = version;
    }

    let upload: { body: ReadableStream<Uint8Array> | Uint8Array; contentType: string } | undefined;
    if (raw) {
      const announced = Number(request.headers.get("content-length") ?? 0);
      if (announced > deps.options.uploadBytes) {
        throw new ApiError(WireErrorCode.PayloadTooLarge, `the file is larger than ${deps.options.uploadBytes} bytes`, { limit: deps.options.uploadBytes });
      }
      const type = (request.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim().toLowerCase();
      upload = { body: request.body ?? new Uint8Array(), contentType: type === "" ? "application/octet-stream" : type };
    }
    const range = method.rest?.response === "binary" ? parseRange(request.headers.get("range")) : undefined;

    const output = await deps.dispatch({
      method: method.method,
      params,
      caller,
      signal: request.signal,
      ...(upload === undefined ? {} : { body: upload.body, contentType: upload.contentType }),
      ...(range === undefined ? {} : { range }),
    });
    if (!output.ok) {
      return finish(failureResponse({ status: output.status, error: output.error }, requestId));
    }
    if (output.lines !== undefined) {
      return finish(linesResponse(output.lines, requestId));
    }
    return finish(output.download === undefined ? jsonResponse(output.data, output.status, requestId, method.method) : downloadResponse(output.download, requestId));
  } catch (error) {
    return finish(errorResponse(error, requestId));
  }
}
