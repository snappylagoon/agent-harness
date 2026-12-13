/**
 * One chat call over a binding, between the chat shape and the harness's result: the client hands the binding a checked
 * `ChatRequest`, and what comes back is mapped to an `AiTurn` (`fromChatResult`) or, streamed, to the deltas and the terminal
 * value (`ChunkDeltas` and `StreamAssembler`). A binding never builds an `AiTurn` for chat; this is the one place that does the
 * mapping, for the client and for tests of a binding alike.
 *
 * Embeddings are not a chat call: they go to the binding's own `embed`.
 */

import { AiErrorCode } from "./ErrorCodes";
import { isAiCallError } from "./generation/Result";
import type { AiTurn } from "./generation/Result";
import { StreamAssembler } from "./generation/Streaming";
import type { AiDelta, AiStreamEvent } from "./generation/Streaming";
import { AiUsageFrameSchema } from "./generation/Streaming";
import { repairTextToolCalls } from "./generation/TextToolCalls";
import type { AiCallError } from "./Errors";
import type { ChatRoute, EmbedRequest, IAiBinding } from "./Execution";
import { ChunkDeltas } from "./converters/Boundary";
import { fromChatResult } from "./converters/Chat";
import type { ChatRequest, ConversionReport } from "./converters/Converter";
import { modelRefOf } from "./converters/Registry";
import type { AiProvider, AiResolvedModel } from "./models/Catalogue";
import { requestError } from "./bindings/Errors";

/** A parameter left out of a request, and why: the run record's account of what was not sent. */
export type DroppedField = { readonly field: string; readonly reason: string };

/** A route over one resolved link. `onReport` is told what the converter dropped, emulated or adjusted. */
export function chatRoute(
  resolved: AiResolvedModel,
  options: { readonly requireParameters?: boolean; readonly onReport?: (report: ConversionReport) => void } = {},
): ChatRoute {
  const provider: AiProvider = resolved.provider;
  return {
    model: modelRefOf(resolved),
    provider,
    resolved,
    requireParameters: options.requireParameters ?? false,
    ...(options.onReport === undefined ? {} : { onReport: options.onReport }),
  };
}

/** What one call adds beside its request: the cancel signal, and what the client already dropped from the request. */
export type ChatCallRun = {
  readonly signal?: AbortSignal;
  readonly dropped?: readonly DroppedField[];
};

/** A turn with what was dropped, when anything was. */
function withDropped(turn: AiTurn, dropped: readonly DroppedField[]): AiTurn {
  return dropped.length === 0 ? turn : { ...turn, dropped: [...dropped] };
}

/** The route with a collector for what the converter reports; `dropped()` reads everything dropped so far, the client's first. */
function reporting(route: ChatRoute, before: readonly DroppedField[]): { readonly route: ChatRoute; readonly dropped: () => readonly DroppedField[] } {
  const dropped: DroppedField[] = [...before];
  const onReport = (report: ConversionReport): void => {
    dropped.push(...report.dropped.map((entry) => ({ field: entry.field, reason: entry.reason })));
    route.onReport?.(report);
  };
  return { route: { ...route, onReport }, dropped: () => dropped };
}

/** One call, answered whole: the turn, or the error. A binding that cannot answer in one piece is folded from its stream. */
export async function chatTurn(binding: IAiBinding, request: ChatRequest, route: ChatRoute, run: ChatCallRun = {}): Promise<AiTurn | AiCallError> {
  if (binding.generate === undefined) {
    let last: AiStreamEvent | undefined;
    for await (const event of chatEvents(binding, request, route, run)) {
      last = event;
    }
    return (last ?? requestError(AiErrorCode.IncompleteStream, "the stream ended without its terminal value")) as AiTurn | AiCallError;
  }
  const seen = reporting(route, run.dropped ?? []);
  const result = await binding.generate(request, seen.route, run.signal);
  if (isAiCallError(result)) {
    return result;
  }
  const turn = fromChatResult(result);
  return isAiCallError(turn) ? turn : repairTextToolCalls(withDropped(turn, seen.dropped()), request);
}

/** One embedding call: the binding's own turn, or the error when the provider serves none. */
export async function embedTurn(binding: IAiBinding, request: EmbedRequest, route: ChatRoute, signal?: AbortSignal): Promise<AiTurn | AiCallError> {
  return binding.embed === undefined
    ? requestError(AiErrorCode.UnsupportedKind, `provider '${route.provider.id}' serves no embeddings`)
    : binding.embed(request, signal);
}

/** One call in pieces: the deltas, then the terminal value (the turn or the error), last. */
export async function* chatEvents(binding: IAiBinding, request: ChatRequest, route: ChatRoute, run: ChatCallRun = {}): AsyncGenerator<AiStreamEvent> {
  const seen = reporting(route, run.dropped ?? []);
  const deltasOf = new ChunkDeltas();
  const assembler = new StreamAssembler({ maxOutputTokens: request.max_completion_tokens ?? null });
  for await (const item of binding.stream(request, seen.route, run.signal)) {
    if (isAiCallError(item)) {
      yield item;
      return;
    }
    const converted = deltasOf.chunk(item.chunk, item.providerStop);
    if (isAiCallError(converted)) {
      yield converted;
      return;
    }
    for (const delta of converted) {
      const shown = item.cacheWrite1hTokens !== undefined ? withCacheWrite1h(delta, item.cacheWrite1hTokens) : delta;
      const error = assembler.add(shown);
      if (error !== null) {
        yield error;
        return;
      }
      yield shown;
    }
  }
  const terminal = assembler.finish();
  yield isAiCallError(terminal) ? terminal : repairTextToolCalls(withDropped(terminal, seen.dropped()), request);
}

/** The chat usage has no slot for the 1-hour cache writes: the raw frame's count is set on the usage frame here. */
function withCacheWrite1h(delta: AiDelta, written: number): AiDelta {
  return delta.kind === "usage" ? AiUsageFrameSchema.parse({ ...delta, usage: { ...delta.usage, cacheWrite1hTokens: written } }) : delta;
}
