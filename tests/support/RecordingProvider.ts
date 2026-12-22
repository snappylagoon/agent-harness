import { toolData } from "./ToolData";
import { definePlugin } from "@agent-harness/kernel";

import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { ChatStreamItem, IAiBinding } from "@agent-harness/core/Execution";
import type { ChatRequest, ChatResult } from "@agent-harness/core/converters/Converter";
import { AiFileMedium } from "@agent-harness/core/Media";
import { AiProviderModelSchema, AiProviderSchema, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { multimodalInTextOut } from "@agent-harness/core/models/Capabilities";
import { bindingEntry } from "@agent-harness/plugin-providers/Entry";
import { scriptedChatChunks, scriptedChatResult } from "@agent-harness/plugin-providers/ScriptedChat";
import type { ScriptedChatAnswer } from "@agent-harness/plugin-providers/ScriptedChat";
import { modelAddress, modelEntry } from "@agent-harness/plugin-models/Entry";

export const seen: ChatRequest[] = ((globalThis as { __recordedRequests?: ChatRequest[] }).__recordedRequests ??= []);

class Reading implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;

  private toolReplies(request: ChatRequest): string[] {
    return request.messages.flatMap((message) => {
      if (message.role !== "tool") {
        return [];
      }
      const content = (message as { content?: unknown }).content;
      return [typeof content === "string" ? content : JSON.stringify(content)];
    });
  }

  private textFile(listing: string): string {
    const files = toolData<{ files: { id: string; media_type: string }[] }>(listing).files;
    return files.find((file) => file.media_type === "text/plain")?.id ?? "none";
  }

  private answer(request: ChatRequest): ScriptedChatAnswer {
    seen.push(request);
    const results = this.toolReplies(request);
    const use = (name: string, input: Record<string, unknown>): ScriptedChatAnswer => ({ tools: [{ id: `c${results.length}`, name, input }] });
    if (results.length === 0) {
      return use("attachment_list", {});
    }
    if (results.length === 1) {
      return use("attachment_read", { file_id: this.textFile(results[0] ?? "") });
    }
    return { text: "read it", usage: { input: 1, output: 1 } };
  }

  async generate(request: ChatRequest): Promise<ChatResult> {
    return scriptedChatResult(this.answer(request));
  }

  async *stream(request: ChatRequest): AsyncGenerator<ChatStreamItem> {
    yield* scriptedChatChunks(this.answer(request));
  }
}

export default definePlugin<Record<string, never>>({
  name: "provider-recording",
  inject: ["providers", "models"],
  apply(ctx) {
    const provider = AiProviderSchema.parse({ id: "rec", protocol: "fake" });
    const model = AiProviderModelSchema.parse({
      providerId: "rec",
      id: "m",
      settings: modelSettingsOf(multimodalInTextOut({ contextTokens: 100_000, outputTokens: 4000, modalities: [AiFileMedium.Image] })),
    });
    const binding = new Reading();
    ctx.providers.register("rec", bindingEntry(provider, () => binding, "records and reads files"), ctx);
    ctx.models.register(modelAddress(model), modelEntry(model), ctx);
  },
});
