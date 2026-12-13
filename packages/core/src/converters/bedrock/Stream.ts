// The `ConverseStream` events -> ChatStreamChunk. The SDK hands over decoded events; one at a time in, zero or more chunks out.
import type { ChatStreamChunk } from "@agent-harness/openrouter";

import { ChatFinishReason } from "../Converter";
import type { ChatError, ResponseContext, StreamTranslator } from "../Converter";
import { StreamPhase, asRecord } from "../WireHelpers";
import { bedrockError } from "./Errors";
import { MALFORMED_STOP_REASONS, bedrockFinish, bedrockUsage, malformedError, reasoningFormat } from "./Response";
import { base64Text } from "./Wire";
import type { Wire } from "./Wire";

type Delta = ChatStreamChunk["choices"][number]["delta"];

export function createBedrockStream(ctx: ResponseContext): StreamTranslator<Wire> {
  const toolIndexOf = new Map<number, number>();
  let tools = 0;
  let phase: StreamPhase = StreamPhase.Idle;
  const format = reasoningFormat(ctx.model.id);
  const tag = format === undefined ? {} : { format };

  const chunk = (choices: ChatStreamChunk["choices"], extra: Partial<ChatStreamChunk> = {}): ChatStreamChunk => ({
    id: ctx.id,
    object: "chat.completion.chunk",
    created: ctx.created,
    model: ctx.model.id,
    choices,
    ...extra,
  });
  const delta = (value: Delta): ChatStreamChunk => chunk([{ index: 0, delta: value, finish_reason: null }]);
  const failed = (mapped: ChatError): ChatStreamChunk => {
    phase = StreamPhase.Failed;
    return chunk([{ index: 0, delta: {}, finish_reason: ChatFinishReason.Error }], {
      error: { code: mapped.status, message: mapped.body.error.message, metadata: mapped.body.error.metadata },
    });
  };

  return {
    push(event) {
      if (phase === StreamPhase.Failed || phase === StreamPhase.Done) {
        return [];
      }
      if ("messageStart" in event) {
        phase = StreamPhase.Started;
        return [delta({ role: "assistant", content: "" })];
      }
      if ("contentBlockStart" in event) {
        const start = asRecord(event["contentBlockStart"]) ?? {};
        const use = asRecord(asRecord(start["start"])?.["toolUse"]);
        if (use === null) {
          return [];
        }
        const index = tools++;
        toolIndexOf.set(Number(start["contentBlockIndex"]), index);
        return [delta({ tool_calls: [{ index, id: String(use["toolUseId"] ?? ""), type: "function", function: { name: String(use["name"] ?? ""), arguments: "" } }] })];
      }
      if ("contentBlockDelta" in event) {
        const payload = asRecord(event["contentBlockDelta"]) ?? {};
        const block = Number(payload["contentBlockIndex"]);
        const piece = asRecord(payload["delta"]) ?? {};
        if ("text" in piece) {
          return piece["text"] === "" ? [] : [delta({ content: String(piece["text"]) })];
        }
        if ("toolUse" in piece) {
          const index = toolIndexOf.get(block);
          return index === undefined ? [] : [delta({ tool_calls: [{ index, function: { arguments: String(asRecord(piece["toolUse"])?.["input"] ?? "") } }] })];
        }
        const reasoning = asRecord(piece["reasoningContent"]);
        if (reasoning !== null) {
          const redacted = reasoning["redactedContent"] as Uint8Array | undefined;
          if (redacted !== undefined && redacted.length > 0) {
            return [delta({ reasoning_details: [{ type: "reasoning.encrypted", data: base64Text(redacted), index: block, ...tag }] })];
          }
          if (typeof reasoning["signature"] === "string") {
            return [delta({ reasoning_details: [{ type: "reasoning.text", signature: reasoning["signature"], index: block, ...tag }] })];
          }
          const words = String(reasoning["text"] ?? "");
          return [delta({ reasoning: words, reasoning_details: [{ type: "reasoning.text", text: words, index: block, ...tag }] })];
        }
        return [];
      }
      if ("messageStop" in event) {
        const stop = asRecord(event["messageStop"])?.["stopReason"] as string | undefined;
        if (stop !== undefined && MALFORMED_STOP_REASONS.has(stop)) {
          return [failed(malformedError(stop))];
        }
        phase = StreamPhase.Finished;
        return [chunk([{ index: 0, delta: {}, finish_reason: bedrockFinish(stop) }])];
      }
      if ("metadata" in event) {
        const usage = bedrockUsage(asRecord(asRecord(event["metadata"])?.["usage"]));
        if (usage === null) {
          return [failed(bedrockError({ name: "InternalServerException", message: "Converse returned no token counts; usage is never guessed" }))];
        }
        phase = StreamPhase.Done;
        return [chunk([], { usage })];
      }
      for (const [key, value] of Object.entries(event)) {
        if (key.endsWith("Exception")) {
          return [failed(bedrockError({ name: key, message: String(asRecord(value)?.["message"] ?? "") }))];
        }
      }
      return []; // contentBlockStop and anything new: no slot in a chat delta
    },
    end() {
      if (phase === StreamPhase.Failed || phase === StreamPhase.Done) {
        return [];
      }
      // The connection ended before the usage arrived: the answer is incomplete, never a quiet success.
      return [failed(bedrockError({ name: "ModelStreamErrorException", message: "the stream ended before the answer was complete" }))];
    },
  };
}
