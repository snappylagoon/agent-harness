import { createOpenAiCompatibleProvider } from "@snappylagoon/ai/providers/openai-compatible";
import type { OpenAiCompatibleOptions } from "@snappylagoon/ai/providers/openai-compatible";
import type { AiFailure } from "@snappylagoon/ai/contracts";

import type { AiCallError } from "../../Errors";
import { AiErrorCode } from "../../ErrorCodes";
import { requestError, transportError } from "../Errors";
import { callErrorOfChat } from "../../converters/Boundary";
import { openAiErrorMap } from "../../converters/openai";
import { openAiRecord } from "../../converters/openai/OpenAiWire";
import type { OpenAiWire } from "../../converters/openai/OpenAiWire";
import { createOpenAiSseDecoder } from "../openai/Binding";
import { httpCallError, retryAfterMilliseconds } from "../http/HttpCall";
import type { Clock } from "../../Clock";
import type { HttpReadGuard } from "../http/HttpCall";
import { trimBase } from "../http/HttpBinding";
import { sharedAiError } from "./Errors";

type BodyPhase = "open" | "closed";

/** Retain product error details before the public shared provider sanitizes them. */
export function openAiCall(options: OpenAiCompatibleOptions, guard: HttpReadGuard, clock: Clock) {
  let failure: AiCallError | undefined;
  let retryAfterMs: number | undefined;
  let providerStopReason: string | undefined;
  let pendingStopReason: string | undefined;
  const costs: (number | undefined)[] = [];
  const mapTransportError = (error: unknown): AiCallError => httpCallError(error, "OpenAI", trimBase(options.baseUrl));
  const decoder = createOpenAiSseDecoder();
  function inspect(events: readonly OpenAiWire[]): void {
    if (failure) return;
    for (const event of events) {
      if (event["usage"] != null) {
        const cost = openAiRecord(event["usage"])["cost"];
        costs.push(typeof cost === "number" ? cost : undefined);
      }
      for (const choice of Array.isArray(event["choices"]) ? event["choices"] : []) {
        const row = openAiRecord(choice);
        const delta = openAiRecord(row["delta"]);
        const nativeStop = row["native_finish_reason"];
        const rawStop = typeof nativeStop === "string" && nativeStop ? nativeStop : row["finish_reason"];
        if (typeof rawStop === "string" && rawStop) pendingStopReason = rawStop;
        const field = row["logprobs"] != null ? "logprobs"
          : ["images", "audio", "annotations"].find(key => delta[key] != null);
        if (field) {
          failure = requestError(AiErrorCode.UnsupportedSetting, "shared AI cannot represent response field " + field);
          throw new Error("Unrepresentable shared AI response");
        }
      }
      const error = event["error"];
      if (error !== undefined && error !== null) {
        const code = openAiRecord(error)["code"];
        failure = callErrorOfChat(openAiErrorMap({ status: typeof code === "number" ? code : 500, body: event }));
        return;
      }
    }
  }
  function observe(response: Response): Response {
    if (!response.body) return response;
    const reader = response.body.getReader();
    let phase: BodyPhase = "open";
    let onAbort = (): void => {};
    const detach = (): void => guard.signal.removeEventListener("abort", onAbort);
    function cancel(reason?: unknown): void {
      if (phase === "closed") return;
      phase = "closed";
      detach();
      // Do not block caller cancellation on an uncooperative source's cancel hook.
      void reader.cancel(reason).catch(() => undefined).then(() => {
        try { reader.releaseLock(); } catch { /* Cleanup cannot replace the primary result. */ }
      });
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        onAbort = () => {
          if (phase === "closed") return;
          controller.error(guard.signal.reason);
          cancel(guard.signal.reason);
        };
        guard.signal.addEventListener("abort", onAbort, { once: true });
        if (guard.signal.aborted) onAbort();
      },
      async pull(controller) {
        guard.arm();
        try {
          const next = await reader.read();
          if (phase === "closed") return;
          if (next.done) {
            if (response.status === 200) inspect(decoder.end());
            phase = "closed";
            detach();
            reader.releaseLock();
            controller.close();
            return;
          }
          if (response.status === 200) inspect(decoder.push(next.value));
          controller.enqueue(next.value);
        } catch (error) {
          if (phase === "closed") return;
          failure ??= mapTransportError(error);
          controller.error(error);
          cancel(error);
        }
      },
      cancel,
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  }
  const backend = createOpenAiCompatibleProvider({ ...options,
    headers: async () => {
      try { return await options.headers?.() ?? {}; }
      catch (error) { failure = mapTransportError(error); throw error; }
    },
    fetch: async (url, init) => {
      try {
        guard.arm();
        const received = await options.fetch(url, init);
        retryAfterMs = retryAfterMilliseconds(received.headers.get("retry-after"), clock.now());
        const response = observe(received);
        if (response.status === 200 && response.body === null) {
          failure = transportError(AiErrorCode.MalformedResponse, "OpenAI's answer had no body");
        }
        if (response.status !== 200) {
          const text = await response.text();
          let body: unknown = text;
          try { body = JSON.parse(text); } catch { /* The existing error mapper also accepts text. */ }
          failure = callErrorOfChat(openAiErrorMap({ status: response.status, body }));
          // The shared provider still owns its terminal event; do not read a body twice.
          return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
        }
        return response;
      } catch (error) {
        failure ??= mapTransportError(error);
        throw error;
      }
    },
  });
  // Enrich only public usage events; parsing, ordering and tool deltas remain AI-owned.
  const provider: typeof backend = { ...backend, async *stream(request, call) {
    for await (const event of backend.stream(request, call)) {
      // A raw read can contain later SSE events. Publish their stop metadata only
      // with the public terminal event, never with an earlier text/tool delta.
      if (event.type === "finish" || event.type === "error") providerStopReason = pendingStopReason;
      if (event.type !== "usage") { yield event; continue; }
      const cost = costs.shift();
      yield cost === undefined ? event : { ...event, usage: { ...event.usage, estimatedCost: { amount: cost, currency: "USD" } } };
    }
  } };
  return { provider, mapError: (error: AiFailure): AiCallError => failure ?? sharedAiError(error),
    retryAfterMs: () => retryAfterMs, providerStopReason: () => providerStopReason };
}
