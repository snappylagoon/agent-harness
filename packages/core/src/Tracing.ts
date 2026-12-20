import {
  ROOT_CONTEXT,
  SpanStatusCode,
  context,
  metrics,
  trace,
  type Attributes,
  type Context,
  type Span as OtelSpan,
} from "@opentelemetry/api";

const TRACER = "agent_kit";
const TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export class Span {
  constructor(private readonly inner: OtelSpan | null) {}

  set(key: string, value: string | number | boolean | null | undefined): void {
    if (this.inner !== null && value !== null && value !== undefined) {
      this.inner.setAttribute(key, value);
    }
  }
}

function parentContext(traceparent: string | null | undefined): Context {
  const match = traceparent ? TRACEPARENT.exec(traceparent) : null;
  if (match === null) {
    return context.active();
  }
  const spanContext = {
    traceId: match[1] ?? "",
    spanId: match[2] ?? "",
    traceFlags: parseInt(match[3] ?? "00", 16),
    isRemote: true,
  };
  return trace.isSpanContextValid(spanContext) ? trace.setSpanContext(ROOT_CONTEXT, spanContext) : context.active();
}

export async function span<T>(
  name: string,
  attributes: Readonly<Record<string, unknown>> | null | undefined,
  run: (current: Span) => Promise<T> | T,
  parent?: string | null,
): Promise<T> {
  const kept: Attributes = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      kept[key] = value;
    }
  }
  return trace
    .getTracer(TRACER)
    .startActiveSpan(name, { attributes: kept }, parentContext(parent), async (current): Promise<T> => {
      try {
        return await run(new Span(current));
      } catch (error) {
        current.recordException(error instanceof Error ? error : String(error));
        current.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        current.end();
      }
    });
}

export function traceId(): string | null {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext !== undefined && trace.isSpanContextValid(spanContext) ? spanContext.traceId : null;
}

export const COUNTS: Record<string, number> = {};

export function count(name: string, attributes?: Readonly<Record<string, string | number | boolean>>): void {
  try {
    COUNTS[name] = (COUNTS[name] ?? 0) + 1;
    metrics.getMeter(TRACER).createCounter(name).add(1, { ...attributes });
  } catch {
  }
}
