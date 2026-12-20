import { chatError } from "./Converter";
import type { ApiErrorType, ChatError, ChatRequest, ConversionRefusal, ConversionReport } from "./Converter";

export class RefusedRequest extends Error {
  readonly refusal: ConversionRefusal;

  constructor(refusal: ConversionRefusal) {
    super(refusal.message);
    this.refusal = refusal;
  }
}

export function refuse(field: string, message: string, code?: string): never {
  throw new RefusedRequest(code === undefined ? { field, message } : { field, message, code });
}

export function dropOrRefuse(report: ConversionReport, requireParameters: boolean, field: string, reason: string): void {
  if (requireParameters) {
    refuse(field, reason);
  }
  report.dropped.push({ field, reason });
}

export type DataUri = { readonly mimeType: string; readonly data: string };

export function parseDataUri(value: string): DataUri | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(value);
  return match === null ? null : { mimeType: match[1] as string, data: match[2] as string };
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function clamp(report: ConversionReport, field: string, value: number, min: number, max: number): number {
  const clamped = Math.min(Math.max(value, min), max);
  if (clamped !== value) {
    report.adjusted.push({ field, from: value, to: clamped, reason: `the provider takes ${min} to ${max}` });
  }
  return clamped;
}

export const OPENROUTER_STATUSES: ReadonlySet<number> = new Set([400, 401, 402, 403, 404, 408, 413, 422, 429, 500, 502, 503, 524, 529]);

export function retryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

export function statusError(status: number, message: string, errorType: ApiErrorType, providerCode?: string, retryable?: boolean): ChatError {
  return chatError({ status, message, error_type: errorType, ...(providerCode === undefined ? {} : { provider_code: providerCode }), retryable: retryable ?? retryableStatus(status) });
}

const NEUTRAL: readonly (readonly [field: keyof ChatRequest, neutral: number])[] = [
  ["min_p", 0],
  ["top_a", 0],
  ["repetition_penalty", 1],
  ["frequency_penalty", 0],
  ["presence_penalty", 0],
];

export function withoutNeutral(req: ChatRequest): ChatRequest {
  const copy: Record<string, unknown> = { ...req };
  for (const [field, neutral] of NEUTRAL) {
    if (copy[field] === neutral) {
      delete copy[field];
    }
  }
  return copy as ChatRequest;
}

export const StreamPhase = { Idle: "idle", Started: "started", Finished: "finished", Done: "done", Failed: "failed" } as const;
export type StreamPhase = (typeof StreamPhase)[keyof typeof StreamPhase];

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function stripSchemaKeywords(schema: unknown, keywords: ReadonlySet<string>): { schema: unknown; stripped: string[] } {
  const stripped = new Set<string>();
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map(visit);
    }
    const record = asRecord(node);
    if (record === null) {
      return node;
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      if (keywords.has(key)) {
        stripped.add(key);
        continue;
      }
      out[key] = key === "properties" || key === "$defs" || key === "definitions" ? visitMap(value) : visit(value);
    }
    return out;
  };
  const visitMap = (node: unknown): unknown => {
    const record = asRecord(node);
    return record === null ? node : Object.fromEntries(Object.entries(record).map(([key, value]) => [key, visit(value)]));
  };
  const result = visit(schema);
  return { schema: result, stripped: [...stripped].sort() };
}
