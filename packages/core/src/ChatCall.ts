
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

export type DroppedField = { readonly field: string; readonly reason: string };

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

export type ChatCallRun = {
  readonly signal?: AbortSignal;
  readonly dropped?: readonly DroppedField[];
};

function withDropped(turn: AiTurn, dropped: readonly DroppedField[]): AiTurn {
  return dropped.length === 0 ? turn : { ...turn, dropped: [...dropped] };
}

function reporting(route: ChatRoute, before: readonly DroppedField[]): { readonly route: ChatRoute; readonly dropped: () => readonly DroppedField[] } {
  const dropped: DroppedField[] = [...before];
  const onReport = (report: ConversionReport): void => {
    dropped.push(...report.dropped.map((entry) => ({ field: entry.field, reason: entry.reason })));
    route.onReport?.(report);
  };
  return { route: { ...route, onReport }, dropped: () => dropped };
}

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
  const converted = fromChatResult(result, result.providerStopReason === undefined ? {} : { providerStopReason: result.providerStopReason });
  const turn = result.usageSnapshot === undefined ? converted : { ...converted, usageSnapshot: result.usageSnapshot };
  return isAiCallError(turn) ? turn : repairTextToolCalls(withDropped(turn, seen.dropped()), request);
}

export async function embedTurn(binding: IAiBinding, request: EmbedRequest, route: ChatRoute, signal?: AbortSignal): Promise<AiTurn | AiCallError> {
  return binding.embed === undefined
    ? requestError(AiErrorCode.UnsupportedKind, `provider '${route.provider.id}' serves no embeddings`)
    : binding.embed(request, signal);
}

export async function* chatEvents(binding: IAiBinding, request: ChatRequest, route: ChatRoute, run: ChatCallRun = {}): AsyncGenerator<AiStreamEvent> {
  const seen = reporting(route, run.dropped ?? []);
  const deltasOf = new ChunkDeltas();
  const assembler = new StreamAssembler({ maxOutputTokens: request.max_completion_tokens ?? null });
  let usageSnapshot: import("./generation/UsageSnapshot").AiUsageSnapshot | undefined;
  for await (const item of binding.stream(request, seen.route, run.signal)) {
    if (isAiCallError(item)) {
      yield item;
      return;
    }
    usageSnapshot = item.usageSnapshot ?? usageSnapshot;
    const converted = deltasOf.chunk(item.chunk, item.providerStop);
    if (isAiCallError(converted)) {
      yield usageSnapshot === undefined ? converted : { ...converted, usageSnapshot };
      return;
    }
    for (const delta of converted) {
      const shown = item.cacheWrite1hTokens !== undefined ? withCacheWrite1h(delta, item.cacheWrite1hTokens) : delta;
      const error = assembler.add(shown);
      if (error !== null) {
        yield usageSnapshot === undefined ? error : { ...error, usageSnapshot };
        return;
      }
      yield shown;
    }
  }
  const assembled = assembler.finish();
  const terminal = usageSnapshot === undefined ? assembled : { ...assembled, usageSnapshot };
  yield isAiCallError(terminal) ? terminal : repairTextToolCalls(withDropped(terminal, seen.dropped()), request);
}

function withCacheWrite1h(delta: AiDelta, written: number): AiDelta {
  return delta.kind === "usage" ? AiUsageFrameSchema.parse({ ...delta, usage: { ...delta.usage, cacheWrite1hTokens: written } }) : delta;
}
