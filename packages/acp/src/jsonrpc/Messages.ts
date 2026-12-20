
export type JsonRpcId = number | string;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResultResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcResultResponse | JsonRpcErrorResponse;
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

export const JsonRpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
} as const;

export const FrameErrorKind = {
  Parse: "parse",
  NotObject: "not_object",
  Batch: "batch",
  InvalidMessage: "invalid_message",
} as const;
export type FrameErrorKind = (typeof FrameErrorKind)[keyof typeof FrameErrorKind];

export interface FrameError {
  kind: FrameErrorKind;
  line: string;
  detail: string;
}

export type FrameEvent = { ok: true; message: JsonRpcMessage } | { ok: false; error: FrameError };

export function isJsonRpcRequest(m: JsonRpcMessage): m is JsonRpcRequest {
  return "method" in m && "id" in m;
}
export function isJsonRpcNotification(m: JsonRpcMessage): m is JsonRpcNotification {
  return "method" in m && !("id" in m);
}
export function isJsonRpcResponse(m: JsonRpcMessage): m is JsonRpcResponse {
  return !("method" in m);
}

function isId(v: unknown): v is JsonRpcId {
  return typeof v === "number" || typeof v === "string";
}

export function classifyMessage(value: unknown, line: string, options: { headerOptional?: boolean } = {}): FrameEvent {
  const bad = (kind: FrameErrorKind, detail: string): FrameEvent => ({ ok: false, error: { kind, line, detail } });
  if (Array.isArray(value)) return bad(FrameErrorKind.Batch, "batches are not supported");
  if (value === null || typeof value !== "object") return bad(FrameErrorKind.NotObject, "frame is not a JSON object");
  const o = value as Record<string, unknown>;
  const headerOk = o.jsonrpc === "2.0" || (options.headerOptional === true && !("jsonrpc" in o));
  if (!headerOk) return bad(FrameErrorKind.InvalidMessage, 'missing "jsonrpc": "2.0"');
  if ("method" in o) {
    if (typeof o.method !== "string" || o.method === "") return bad(FrameErrorKind.InvalidMessage, "method is not a string");
    if ("id" in o && !isId(o.id)) return bad(FrameErrorKind.InvalidMessage, "id is not a number or string");
    return { ok: true, message: o as unknown as JsonRpcMessage };
  }
  const hasResult = "result" in o;
  const hasError = "error" in o;
  if (hasResult === hasError) return bad(FrameErrorKind.InvalidMessage, "response needs exactly one of result and error");
  if (hasError) {
    const e = o.error as Record<string, unknown> | null;
    if (e === null || typeof e !== "object" || typeof e.code !== "number" || typeof e.message !== "string") {
      return bad(FrameErrorKind.InvalidMessage, "error object needs a numeric code and a message");
    }
    if (o.id !== null && !isId(o.id)) return bad(FrameErrorKind.InvalidMessage, "id is not a number, string or null");
  } else if (!isId(o.id)) {
    return bad(FrameErrorKind.InvalidMessage, "response id is not a number or string");
  }
  return { ok: true, message: o as unknown as JsonRpcMessage };
}

export function serializeMessage(message: JsonRpcMessage): string {
  const line = JSON.stringify(message);
  if (line.includes("\n") || line.includes("\r")) throw new Error("serialized frame contains a raw newline");
  return line;
}
