/**
 * The history a model is sent, with its reasoning filtered by the model's adapter (`Adapter.ts`).
 *
 * One function, called by the client before any binding (so the fake model, Ollama, Bedrock and the model gateway all get
 * it). It reads the reasoning the chat shape carries (`reasoning_details`, which keeps the signature and the family that wrote
 * it) and is idempotent.
 */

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

/** Whether an assistant message says anything besides its reasoning. */
function speaks(message: Message): boolean {
  const content = "content" in message ? message.content : undefined;
  const text = typeof content === "string" ? content !== "" : Array.isArray(content) && content.length > 0;
  return text || ((message as { tool_calls?: unknown[] }).tool_calls?.length ?? 0) > 0;
}

/** The request with the reasoning blocks `keep` refuses dropped, and an assistant message left empty by it with them. */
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

/** The request with every reasoning block dropped: what a model that fails on replayed reasoning is sent (`reasoningReplay`). */
export function chatWithoutReasoning(request: ChatRequest): ChatRequest {
  return filterReasoning(request, () => false);
}

/**
 * The request with every earlier reasoning block the adapter will not take dropped, or the refusal when the call cannot
 * continue without one.
 *
 * A family that signs (`own_signed`, Claude) asks that, while it thinks, the assistant messages of the turn in progress
 * (the tool loop after the person's last message) keep their thinking blocks next to the tool calls. If a block of that
 * turn was written by another family it cannot be sent and cannot be made up, so the call is refused with a way out
 * (turn reasoning off) instead of failing on the provider's side. Earlier turns' blocks may always be dropped.
 */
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

/** The assistant messages after the person's last message: the tool loop a model is still in. */
function turnInProgress(messages: readonly Message[]): readonly Message[] {
  let from = messages.length;
  while (from > 0 && messages[from - 1]!.role !== "user") {
    from -= 1;
  }
  return messages.slice(from).filter((message) => message.role === "assistant");
}
