import { AiMessageSchema, AiRole, AiToolUseSchema } from "@agent-harness/core/Authoring";
import type { AiContent, AiDelta, AiMessage } from "@agent-harness/core/Authoring";

/** Visible progress since the last accepted steer, in first-occurrence order. */
export class WorkStream {
  private readonly content = new Map<string, AiContent>();

  add(delta: AiDelta): void {
    if (delta.kind === "tool_use_start") {
      this.content.set(`tool_use:${delta.index}`, AiToolUseSchema.parse({ toolUseId: delta.toolUseId, name: delta.name, input: {} }));
      return;
    }
    if (delta.kind !== "text" && delta.kind !== "reasoning") return;
    if (delta.text === "") return;
    const key = `${delta.kind}:${delta.index}`;
    const prior = this.content.get(key);
    const text = (prior?.kind === "text" || prior?.kind === "reasoning" ? prior.text : "") + delta.text;
    this.content.set(key, delta.kind === "text"
      ? { kind: "text", text }
      : { kind: "reasoning", text, signature: delta.signature, redactedData: delta.redactedData, origin: null });
  }

  take(messageId: string | null): AiMessage | null {
    if (this.content.size === 0) return null;
    const message = AiMessageSchema.parse({ id: messageId, role: AiRole.ASSISTANT, content: [...this.content.values()] });
    this.clear();
    return message;
  }

  clear(): void {
    this.content.clear();
  }
}
