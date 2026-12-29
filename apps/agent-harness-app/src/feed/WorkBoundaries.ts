import { WORK_BOUNDARY_EXTENSION } from "@agent-harness/protocol/TranscriptMessages";
import { asArray, asDict, asString } from "../lib/Json";
import type { Dict } from "../lib/Json";

export type WorkBoundary = { readonly message: Dict; readonly progress: Dict | null };

export function workBoundariesOf(message: Dict): WorkBoundary[] {
  if (message.role !== "step") return [];
  return asArray(message.content).flatMap((raw) => {
    const record = asDict(raw);
    if (record.kind !== "extension" || record.type !== WORK_BOUNDARY_EXTENSION) return [];
    return [{ message: asDict(record.message), progress: record.progress == null ? null : asDict(record.progress) }];
  });
}

/** A final model message repeats the progress captured before the steering boundary. */
export function withoutCapturedProgress(message: Dict, captured: readonly Dict[]): Dict {
  captured = captured.filter((one) => asString(one.id) === asString(message.id));
  if (captured.length === 0) return message;
  const toolIds = new Set(captured.flatMap((one) => asArray(one.content).map(asDict)).filter((part) => part.kind === "tool_use").map((part) => asString(part.toolUseId ?? part.tool_use_id)));
  const remaining = new Map<string, number>();
  for (const kind of ["text", "reasoning"]) {
    const textOfKind = (messages: readonly Dict[]): string => messages.flatMap((one) => asArray(one.content).map(asDict))
      .filter((part) => part.kind === kind).map((part) => asString(part.text)).join("");
    const prefix = textOfKind(captured);
    if (prefix !== "" && textOfKind([message]).startsWith(prefix)) remaining.set(kind, prefix.length);
  }
  return { ...message, content: asArray(message.content).flatMap((raw) => {
    const part = asDict(raw);
    const kind = asString(part.kind);
    if (kind === "tool_use" && toolIds.has(asString(part.toolUseId ?? part.tool_use_id))) return [];
    const length = remaining.get(kind) ?? 0;
    if (length === 0) return [raw];
    const text = asString(part.text);
    const cut = Math.min(length, text.length);
    remaining.set(kind, length - cut);
    return cut === text.length ? [] : [{ ...part, text: text.slice(cut) }];
  }) };
}

/** Expand presentation boundaries without changing the model's tool/result pairing or replay context. */
export function expandWorkBoundaries<T extends { readonly id: string; readonly message: unknown; readonly sequence?: number }>(messages: readonly T[], fromSequence: number | null = null): T[] {
  const moved = new Set(messages.flatMap((entry) => workBoundariesOf(asDict(entry.message)).map((one) => asString(one.message.id))));
  const present = new Set(messages.filter((entry) => asDict(entry.message).role === "user" && (fromSequence === null || (entry.sequence ?? 0) >= fromSequence)).map((entry) => entry.id));
  const shown = new Set<string>();
  const out: T[] = [];
  const captured = new Map<string, Dict[]>();
  for (const entry of messages) {
    const message = asDict(entry.message);
    const boundaries = workBoundariesOf(message);
    const progress = captured.get(asString(message.id, entry.id)) ?? [];
    out.push(...(message.role === "user" && moved.has(asString(message.id, entry.id)) ? []
      : message.role === "assistant" ? [{ ...entry, message: withoutCapturedProgress(message, progress) }] : [entry]));
    const inPage = fromSequence === null || (entry.sequence ?? 0) >= fromSequence;
    for (const boundary of boundaries) {
      const id = asString(boundary.message.id);
      if (shown.has(id)) continue;
      shown.add(id);
      if (boundary.progress !== null) {
        if (inPage) out.push({ ...entry, id: `${entry.id}:progress`, message: boundary.progress });
        const modelId = asString(boundary.progress.id);
        captured.set(modelId, [...(captured.get(modelId) ?? []), boundary.progress]);
      }
      if (inPage || present.has(id)) out.push({ ...entry, id, message: boundary.message });
    }
  }
  return out;
}
