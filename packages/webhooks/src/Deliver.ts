import { type BusEvent, toWire } from "@agent-harness/event-bus";
import { sign } from "./Signature";
import type { FetchLike } from "./UrlGuard";

export const DELIVERY_TIMEOUT_MS = 10_000;

export type DeliverInput = {
  subscription: { id: string; url: string };
  /** The `whsec_` signing secret. */
  secret: string;
  event: BusEvent;
  now: () => number;
  /** Pass the `guardedFetch` of the service: it refuses private addresses and redirects. */
  fetch: FetchLike;
  timeoutMs?: number;
  /** The body to send instead of the bus envelope (plugin reactions send the change event itself). */
  payload?: unknown;
  /** Sent as the `idempotency-key` header: a receiver drops a repeat of one delivery. */
  idempotencyKey?: string;
};

export type DeliverResult = {
  ok: boolean;
  statusCode: number | null;
  durationMs: number;
  error: string | null;
  /** The `retry-after` of a failure answer, in milliseconds (seconds form only); null when absent. */
  retryAfterMs?: number | null;
};

/**
 * One signed POST of the event envelope (wire shape, snake_case). A 2xx is success; any other status, a 3xx
 * (redirects are never followed), a timeout or a network error is a failure. The response body is discarded.
 */
export async function deliverOnce(input: DeliverInput): Promise<DeliverResult> {
  const body = JSON.stringify(input.payload ?? toWire(input.event));
  const timestamp = Math.floor(input.now() / 1000);
  const started = input.now();
  const elapsed = (): number => Math.max(0, input.now() - started);
  try {
    const signature = await sign(input.secret, input.event.id, timestamp, body);
    const response = await input.fetch(input.subscription.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeoutMs ?? DELIVERY_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "webhook-id": input.event.id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signature,
        ...(input.idempotencyKey === undefined ? {} : { "idempotency-key": input.idempotencyKey }),
      },
      body,
    });
    await response.body?.cancel();
    if (response.status >= 200 && response.status < 300) {
      return { ok: true, statusCode: response.status, durationMs: elapsed(), error: null };
    }
    const error = response.status >= 300 && response.status < 400 ? `redirect refused (${response.status})` : `http ${response.status}`;
    const seconds = Number(response.headers.get("retry-after"));
    const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : null;
    return { ok: false, statusCode: response.status, durationMs: elapsed(), error, retryAfterMs };
  } catch (error) {
    return { ok: false, statusCode: null, durationMs: elapsed(), error: error instanceof Error ? error.message : String(error) };
  }
}
