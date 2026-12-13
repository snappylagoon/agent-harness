// Small pure helpers the Anthropic and Gemini converters share: refusals, the drop-or-refuse rule, data URIs, error bodies and the
// JSON schema rewrite that strips keywords a provider cannot enforce. No I/O, no clock, no random.
import { chatError } from "./Converter";
import type { ApiErrorType, ChatError, ChatRequest, ConversionRefusal, ConversionReport } from "./Converter";

/** A request the converter cannot honour; thrown inside a converter and turned into a `Result` at its edge. */
export class RefusedRequest extends Error {
  readonly refusal: ConversionRefusal;

  constructor(refusal: ConversionRefusal) {
    super(refusal.message);
    this.refusal = refusal;
  }
}

/** Refuse before any network call: the field is named in the message. */
export function refuse(field: string, message: string, code?: string): never {
  throw new RefusedRequest(code === undefined ? { field, message } : { field, message, code });
}

/** A field that is only a hint: dropped and reported, or refused when `provider.require_parameters` is true. */
export function dropOrRefuse(report: ConversionReport, requireParameters: boolean, field: string, reason: string): void {
  if (requireParameters) {
    refuse(field, reason);
  }
  report.dropped.push({ field, reason });
}

export type DataUri = { readonly mimeType: string; readonly data: string };

/** `data:<mime>;base64,<data>` split; `null` for anything else (a URL, plain text, a non-base64 data URI). */
export function parseDataUri(value: string): DataUri | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(value);
  return match === null ? null : { mimeType: match[1] as string, data: match[2] as string };
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** Clamp into [min, max]; records the change when there was one. */
export function clamp(report: ConversionReport, field: string, value: number, min: number, max: number): number {
  const clamped = Math.min(Math.max(value, min), max);
  if (clamped !== value) {
    report.adjusted.push({ field, from: value, to: clamped, reason: `the provider takes ${min} to ${max}` });
  }
  return clamped;
}

/** HTTP statuses the OpenRouter error body can carry. */
export const OPENROUTER_STATUSES: ReadonlySet<number> = new Set([400, 401, 402, 403, 404, 408, 413, 422, 429, 500, 502, 503, 524, 529]);

/** Worth another attempt: request timeout, conflict, throttle, and every server fault. */
export function retryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

/** An OpenRouter error for a provider failure; `retryable` follows the status unless said. */
export function statusError(status: number, message: string, errorType: ApiErrorType, providerCode?: string, retryable?: boolean): ChatError {
  return chatError({ status, message, error_type: errorType, ...(providerCode === undefined ? {} : { provider_code: providerCode }), retryable: retryable ?? retryableStatus(status) });
}

/** Penalties and cut-offs at their neutral value are no request at all: the policy must not see them as set. */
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

/** Where a stream translator is: nothing seen, the answer begun, its finish chunk sent, its usage chunk sent (nothing more is taken), or failed. */
export const StreamPhase = { Idle: "idle", Started: "started", Finished: "finished", Done: "done", Failed: "failed" } as const;
export type StreamPhase = (typeof StreamPhase)[keyof typeof StreamPhase];

/** A JSON object, or `null`. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Keywords of a JSON schema dropped from `schema` (deeply, in place on a copy), by name with how many times. */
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
      // `properties` and `$defs` map NAMES to schemas: a property called like a keyword is not the keyword.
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
