
import { requestError } from "../bindings/Errors";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";
import { reasoningFromDetail } from "../converters/Chat";
import type { ChatRequest } from "../converters/Converter";
import { chatReasoningEffort } from "../Execution";
import type { AiResolvedTextSettings } from "../generation/Settings";
import { ReasoningReplay, replayable } from "./Adapter";
import type { AiReasoningAdapter } from "./Adapter";

type Message = ChatRequest["messages"][number];
type Details = NonNullable<Extract<Message, { role: "assistant" }>["reasoning_details"]>;

function detailsOf(message: Message): Details {
  return message.role === "assistant" ? ((message as { reasoning_details?: Details }).reasoning_details ?? []) : [];
}

function replayableDetail(adapter: AiReasoningAdapter, detail: Details[number]): boolean {
  const part = reasoningFromDetail(detail);
  return part !== null && replayable(adapter, part);
}

function speaks(message: Message): boolean {
  const content = "content" in message ? message.content : undefined;
  const text = typeof content === "string" ? content !== "" : Array.isArray(content) && content.length > 0;
  return text || ((message as { tool_calls?: unknown[] }).tool_calls?.length ?? 0) > 0;
}

function filterReasoning(request: ChatRequest, keep: (detail: Details[number]) => boolean): ChatRequest {
  if (!request.messages.some((message) => detailsOf(message).some((detail) => !keep(detail)))) {
    return request;
  }
  const messages: Message[] = [];
  for (const message of request.messages) {
    const details = detailsOf(message);
    if (!details.some((detail) => !keep(detail))) {
      messages.push(message);
      continue;
    }
    const kept = details.filter(keep);
    const { reasoning_details: _dropped, ...rest } = message as Message & { reasoning_details?: Details };
    const next = (kept.length > 0 ? { ...rest, reasoning_details: kept } : rest) as Message;
    if (kept.length > 0 || speaks(next)) {
      messages.push(next);
    }
  }
  return { ...request, messages };
}

export function chatWithoutReasoning(request: ChatRequest): ChatRequest {
  return filterReasoning(request, () => false);
}

export function replayableRequest(request: ChatRequest, adapter: AiReasoningAdapter): ChatRequest | AiCallError {
  const kept = filterReasoning(request, (detail) => replayableDetail(adapter, detail));
  const settings = { reasoning: chatReasoningEffort(request), modelId: request.model ?? "" } as unknown as AiResolvedTextSettings;
  if (adapter.replay !== ReasoningReplay.OwnSigned || !adapter.thinks(settings)) {
    return kept;
  }
  const lost = turnInProgress(request.messages).some((message) => {
    const details = detailsOf(message);
    return details.some((detail) => !replayableDetail(adapter, detail)) && !details.some((detail) => replayableDetail(adapter, detail));
  });
  if (lost) {
    return requestError(
      AiErrorCode.UnsupportedSetting,
      "this turn's reasoning was written by another model and cannot be sent to this one while it is thinking: " +
        "turn reasoning off for this model, or start a new turn",
    );
  }
  return kept;
}

function turnInProgress(messages: readonly Message[]): readonly Message[] {
  let from = messages.length;
  while (from > 0 && messages[from - 1]!.role !== "user") {
    from -= 1;
  }
  return messages.slice(from).filter((message) => message.role === "assistant");
}
