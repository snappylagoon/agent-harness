import {
  AiMessageSchema,
  AiRole,
  aiMessageSkills,
  promptTokens,
  roughTokenCounter,
  type AiMessage,
  type AiToolResult,
} from "@agent-harness/core/Authoring";
import { wellFormedPrefix } from "@agent-harness/core/Authoring";

export const FILL = 0.8;
export const KEEP_CHARS = 2_000;

export function level(sizes: readonly number[], need: number): number {
  for (let k = 1; k <= sizes.length; k += 1) {
    const cap = Math.floor((sizes.slice(0, k).reduce((a, b) => a + b, 0) - need) / k);
    if (k === sizes.length || cap >= (sizes[k] as number)) {
      return Math.max(cap, 0);
    }
  }
  return 0;
}

/** Cut to a head and a tail on whole code points; writes the removed code units to `measure.removed` when given. */
export function cutText(output: string, cap: number, measure?: { removed: number }): string {
  const left = wellFormedPrefix(output, Math.floor(cap / 2));
  let right = output.length - (cap - Math.floor(cap / 2));
  if (right < output.length && /[\uDC00-\uDFFF]/.test(output[right]!)) right++;
  const removed = right - left.length;
  if (measure !== undefined) measure.removed = removed;
  return `${left}\n\n[... ${removed} of ${output.length} characters cut here to fit the model's context window ...]\n\n${output.slice(right)}`;
}

// Retain both ends of a result and charge the omission notice to its budget.
function fitToolOutput(output: string, budget: number): { text: string; removed: number } {
  const measure = { removed: 0 };
  let low = 0;
  let high = output.length;
  let best = { text: cutText(output, 0, measure), removed: measure.removed };
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    const text = cutText(output, mid, measure);
    if (promptTokens(text) > budget) high = mid;
    else {
      best = { text, removed: measure.removed };
      low = mid;
    }
  }
  return best;
}

/** Target the input token allowance, or halve tool tokens after an unexpected refusal. */
export function shrinkToolResults(
  messages: readonly AiMessage[],
  options: { readonly extraTokens: number; readonly room: number | null },
): readonly [readonly AiMessage[], Record<string, number>] | null {
  const sizes = new Map<string, number>();
  for (const message of messages) {
    if (message.role === AiRole.TOOL) {
      for (const part of message.content) {
        if (part.kind === "tool_result") {
          sizes.set(part.toolUseId, promptTokens(part.output));
        }
      }
    }
  }
  if (sizes.size === 0) {
    return null;
  }
  const sizeList = [...sizes.values()];
  const toolTokens = sizeList.reduce((a, b) => a + b, 0);
  const total = roughTokenCounter(messages) + options.extraTokens;
  const need = options.room !== null && total > options.room ? total - options.room : Math.floor(toolTokens / 2);
  const cap = level([...sizeList].sort((a, b) => b - a), need);
  const cut: Record<string, number> = {};
  const out: AiMessage[] = [];
  for (const message of messages) {
    if (message.role !== AiRole.TOOL) {
      out.push(message);
      continue;
    }
    const content = message.content.map((part) => {
      if (part.kind === "tool_result" && (sizes.get(part.toolUseId) ?? 0) > cap) {
        const fitted = fitToolOutput(part.output, cap);
        if (fitted.text.length >= part.output.length) return part;
        cut[part.toolUseId] = fitted.removed;
        const shortened: AiToolResult = { ...part, output: fitted.text };
        return shortened;
      }
      return part;
    });
    out.push(AiMessageSchema.parse({ ...message, content }));
  }
  return Object.keys(cut).length === 0 ? null : [out, cut];
}

/** Cuts the named tool results, the same way each time: what a stored shrink record replays. `keep` is in characters. */
export function cutToolResults(message: AiMessage, keep: ReadonlyMap<string, number>): AiMessage {
  if (message.role !== AiRole.TOOL || !message.content.some((part) => part.kind === "tool_result" && keep.has(part.toolUseId))) {
    return message;
  }
  const content = message.content.map((part) =>
    part.kind === "tool_result" && part.output.length > (keep.get(part.toolUseId) ?? Infinity)
      ? ({ ...part, output: cutText(part.output, keep.get(part.toolUseId)!) } satisfies AiToolResult)
      : part,
  );
  return AiMessageSchema.parse({ ...message, content });
}

/** Keeps the newest payload of each skill; an older one of the same name is dropped. */
export function dedupeSkillParts(messages: readonly AiMessage[]): readonly AiMessage[] {
  const seen = new Set<string>();
  const out: AiMessage[] = [];
  for (const message of [...messages].reverse()) {
    const skills = aiMessageSkills(message);
    const drop = new Set<unknown>();
    for (const part of [...skills].reverse()) {
      const name = part.source?.name as string;
      if (seen.has(name)) {
        drop.add(part);
      }
      seen.add(name);
    }
    const content = message.content.filter((part) => !drop.has(part));
    // a message that would be left empty stays as it is
    out.push(drop.size === 0 || content.length === 0 ? message : AiMessageSchema.parse({ ...message, content }));
  }
  return out.reverse();
}
