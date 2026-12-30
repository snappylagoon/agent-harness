import { AiErrorCode } from "../../ErrorCodes";
import type { AiCallError } from "../../Errors";
import { requestError, transportError } from "../Errors";

export const DEFAULT_READ_TIMEOUT = 300;
class HttpReadTimeout extends Error {}
const UNREACHABLE = new Set(["ConnectionRefused", "ECONNREFUSED", "ENOTFOUND", "ECONNRESET", "EAI_AGAIN", "FailedToOpenSocket"]);
export type HttpReadGuard = { readonly signal: AbortSignal; readonly arm: () => void; readonly release: () => void };

export function httpCallError(error: unknown, name: string, baseUrl: string): AiCallError {
  const failure = error instanceof Error ? error : new Error(String(error));
  const code = (failure as { code?: unknown }).code;
  const cause = (failure as { cause?: { code?: unknown } }).cause;
  if (failure instanceof HttpReadTimeout || failure.name === "TimeoutError" || (failure.name === "AbortError" && failure.cause instanceof HttpReadTimeout)) {
    return transportError(AiErrorCode.Timeout, `${name} at ${baseUrl} did not answer in time`);
  }
  if (failure.name === "AbortError") {
    return requestError(AiErrorCode.Canceled, `the call to ${name} was canceled`);
  }
  if (
    (typeof code === "string" && UNREACHABLE.has(code)) ||
    (typeof cause?.code === "string" && UNREACHABLE.has(cause.code)) ||
    failure.message.includes("Unable to connect") ||
    failure.message === "fetch failed"
  ) {
    return transportError(AiErrorCode.Unreachable, `no ${name} at ${baseUrl}`);
  }
  return transportError(AiErrorCode.HttpError, `${failure.name}: ${failure.message}`);
}

export function createReadGuard(readTimeoutMilliseconds: number, outer?: AbortSignal): HttpReadGuard {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const forward = (): void => controller.abort(outer?.reason);
  if (outer?.aborted) {
    forward();
  }
  outer?.addEventListener("abort", forward, { once: true });
  return {
    signal: controller.signal,
    arm: () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new HttpReadTimeout("read timeout")), readTimeoutMilliseconds);
    },
    release: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", forward);
      controller.abort();
    },
  };
}

/** Retry-After accepts a nonnegative delta in seconds or an HTTP date. */
export function retryAfterMilliseconds(value: string | null, now: Date): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const numeric = Number(text);
  if (!Number.isNaN(numeric)) {
    const milliseconds = numeric * 1000;
    return Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : undefined;
  }
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, at - now.getTime()) : undefined;
}
