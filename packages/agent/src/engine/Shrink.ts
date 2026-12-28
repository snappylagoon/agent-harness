import {
  AiMessageSchema,
  AiRole,
  aiMessageSkills,
  promptTokens,
  roughTokenCounter,
  type AiMessage,
} from "@agent-harness/core/Authoring";
import type { AiToolResult } from "@agent-harness/core/Messages";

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

function cut(output: string, cap: number): { text: string; removed: number } {
  let left = Math.floor(cap / 2);
  let right = output.length - (cap - left);
  if (left > 0 && /[\uD800-\uDBFF]/.test(output[left - 1]!)) left--;
  if (right < output.length && /[\uDC00-\uDFFF]/.test(output[right]!)) right++;
  const removed = right - left;
  const text = `${output.slice(0, left)}\n\n[... ${removed} of ${output.length} characters cut here to fit the model's context window ...]\n\n${output.slice(right)}`;
  return { text, removed };
}

export function cutText(output: string, cap: number): string {
  return cut(output, cap).text;
}

// Retain both ends of a result and charge the omission notice to its budget.
function fitToolOutput(output: string, budget: number): { text: string; removed: number } {
  let low = 0;
  let high = output.length;
  let best = cut(output, 0);
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    const option = cut(output, mid);
    if (promptTokens(option.text) > budget) high = mid;
    else {
      best = option;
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

/** Cuts the named tool results to KEEP_CHARS, the same way each time: what a stored shrink record replays. */
export function cutToolResults(message: AiMessage, ids: ReadonlySet<string>): AiMessage {
  if (message.role !== AiRole.TOOL || !message.content.some((part) => part.kind === "tool_result" && ids.has(part.toolUseId))) {
    return message;
  }
  const content = message.content.map((part) =>
    part.kind === "tool_result" && ids.has(part.toolUseId) && part.output.length > KEEP_CHARS
      ? ({ ...part, output: cutText(part.output, KEEP_CHARS) } satisfies AiToolResult)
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

/**
 * Stage 2 of compaction: cuts the tool results older than the newest `keepRecentBatches` tool messages and
 * dedupes skill payloads. `inFlight` ids (the turn in flight) are never touched. Returns the tool use ids cut.
 */
export function shrinkOldToolOutputs(
  messages: readonly AiMessage[],
  options: { readonly keepRecentBatches: number; readonly inFlight?: ReadonlySet<string> },
): { readonly messages: readonly AiMessage[]; readonly toolUseIds: readonly string[]; readonly dedupedSkills: boolean } {
  const inFlight = options.inFlight ?? new Set<string>();
  const toolIndexes = messages.flatMap((message, index) => (message.role === AiRole.TOOL ? [index] : []));
  const old = new Set(toolIndexes.slice(0, Math.max(0, toolIndexes.length - options.keepRecentBatches)));
  const toolUseIds: string[] = [];
  const cut = messages.map((message, index) => {
    if (!old.has(index) || (message.id !== null && inFlight.has(message.id))) {
      return message;
    }
    const ids = new Set(
      message.content.flatMap((part) => (part.kind === "tool_result" && part.output.length > KEEP_CHARS ? [part.toolUseId] : [])),
    );
    toolUseIds.push(...ids);
    return cutToolResults(message, ids);
  });
  const deduped = dedupeSkillParts(cut);
  return { messages: deduped, toolUseIds, dedupedSkills: deduped.some((message, index) => message !== cut[index]) };
}
