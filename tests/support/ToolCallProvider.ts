import { definePlugin } from "@agent-harness/kernel";

import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { ChatStreamItem, IAiBinding } from "@agent-harness/core/Execution";
import type { ChatRequest, ChatResult } from "@agent-harness/core/converters/Converter";
import { AiProviderModelSchema, AiProviderSchema, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { bindingEntry } from "@agent-harness/plugin-providers/Entry";
import { scriptedChatChunks, scriptedChatResult } from "@agent-harness/plugin-providers/ScriptedChat";
import type { ScriptedChatAnswer } from "@agent-harness/plugin-providers/ScriptedChat";
import { modelAddress, modelEntry } from "@agent-harness/plugin-models/Entry";

type Calls = { name: string; input: Record<string, unknown> }[];
const shared = globalThis as { __toolCalls?: Calls; __toolRequests?: ChatRequest[] };
export const toolCalls: Calls = (shared.__toolCalls ??= []);
export const requests: ChatRequest[] = (shared.__toolRequests ??= []);

class Calling implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;

  private answer(request: ChatRequest): ScriptedChatAnswer {
    requests.push(request);
    const resultBack = request.messages.at(-1)?.role === "tool";
    const next = resultBack ? undefined : toolCalls.shift();
    return next === undefined
      ? { text: "done", usage: { input: 1, output: 1 } }
      : { tools: [{ id: `c${requests.length}`, name: next.name, input: next.input }], usage: { input: 1, output: 1 } };
  }

  async generate(request: ChatRequest): Promise<ChatResult> {
    return scriptedChatResult(this.answer(request));
  }

  async *stream(request: ChatRequest): AsyncGenerator<ChatStreamItem> {
    yield* scriptedChatChunks(this.answer(request));
  }
}

export default definePlugin<Record<string, never>>({
  name: "provider-tool-calls",
  inject: ["providers", "models"],
  apply(ctx) {
    const provider = AiProviderSchema.parse({ id: "tc", protocol: "fake" });
    const model = AiProviderModelSchema.parse({
      providerId: "tc",
      id: "m",
      settings: modelSettingsOf(textInTextOut({ contextTokens: 100_000, outputTokens: 4000 })),
    });
    const binding = new Calling();
    ctx.providers.register("tc", bindingEntry(provider, () => binding, "makes the tool calls a test lists"), ctx);
    ctx.models.register(modelAddress(model), modelEntry(model), ctx);
  },
});
