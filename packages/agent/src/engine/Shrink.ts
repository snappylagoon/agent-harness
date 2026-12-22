import { AiMessageSchema, AiRole, aiIsDisplayOnlyPart, aiMessageSkills, type AiMessage } from "@agent-harness/core";
import type { AiToolResult } from "@agent-harness/core/Messages";

export const CHARS_PER_TOKEN = 4;
export const FILL = 0.8;
export const KEEP_CHARS = 2_000;

export function messageText(message: AiMessage): string {
  return message.content
    .filter((part) => part.kind === "text" && !aiIsDisplayOnlyPart(part))
    .map((part) => (part.kind === "text" ? part.text : ""))
    .join("\n");
}

export function level(sizes: readonly number[], need: number): number {
  for (let k = 1; k <= sizes.length; k += 1) {
    const cap = Math.floor((sizes.slice(0, k).reduce((a, b) => a + b, 0) - need) / k);
    if (k === sizes.length || cap >= (sizes[k] as number)) {
      return Math.max(cap, 0);
    }
  }
  return 0;
}

export function cutText(output: string, cap: number): string {
  const head = output.slice(0, Math.floor(cap / 2));
  const tail = output.slice(output.length - (cap - Math.floor(cap / 2)));
  const gone = output.length - cap;
  return `${head}\n\n[... ${gone} of ${output.length} characters cut here to fit the model's context window ...]\n\n${tail}`;
}

/**
 * The pure tool-result cutter behind the context-window retry. `extraChars` is the text outside the messages
 * (the system message); `room` is the character budget, or null to cut half of the tool output. Returns null when nothing is cut.
 */
export function shrinkToolResults(
  messages: readonly AiMessage[],
  options: { readonly extraChars: number; readonly room: number | null },
): readonly [readonly AiMessage[], Record<string, number>] | null {
  const sizes = new Map<string, number>();
  for (const message of messages) {
    if (message.role === AiRole.TOOL) {
      for (const part of message.content) {
        if (part.kind === "tool_result") {
          sizes.set(part.toolUseId, part.output.length);
        }
      }
    }
  }
  if (sizes.size === 0) {
    return null;
  }
  const sizeList = [...sizes.values()];
  const toolChars = sizeList.reduce((a, b) => a + b, 0);
  const total = toolChars + messages.reduce((sum, message) => sum + messageText(message).length, 0) + options.extraChars;
  const need = options.room !== null && total > options.room ? total - options.room : Math.floor(toolChars / 2);
  const cap = Math.max(level([...sizeList].sort((a, b) => b - a), need), KEEP_CHARS);
  const cut: Record<string, number> = {};
  const out: AiMessage[] = [];
  for (const message of messages) {
    if (message.role !== AiRole.TOOL) {
      out.push(message);
      continue;
    }
    const content = message.content.map((part) => {
      if (part.kind === "tool_result" && part.output.length > cap) {
        cut[part.toolUseId] = part.output.length - cap;
        const shortened: AiToolResult = { ...part, output: cutText(part.output, cap) };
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
