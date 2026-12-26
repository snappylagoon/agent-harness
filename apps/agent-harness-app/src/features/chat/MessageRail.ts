import { TURN_STATUS_COPY } from "../../feed/TurnStatus";
import { finalTextOf, workOf } from "../../feed/TurnWork";
import type { TurnView } from "../../feed/TurnView";
import { agentResultLabel, backgroundJobLabel } from "../subagents/Rows";


export const RailLabel = { Attachment: "Attachment", SubAgent: "Assignment result", Message: "Message", Working: `${TURN_STATUS_COPY.working}\u2026` } as const;

export type RailMark = {
  readonly turnId: string;
  readonly title: string;
  readonly preview: string;
  readonly hasFinal: boolean;
};

const PREVIEW_CHARS = 400;

export function plainOf(markdown: string): string {
  const plain = markdown
    .replace(/^\s*```[^\n]*$/gm, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>\n]+>/g, " ")
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d+[.)]|\|)\s+/gm, "")
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, " ")
    .replace(/\|/g, " ")
    .replace(/(\*\*|__|~~|[*_`])/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > PREVIEW_CHARS ? `${plain.slice(0, PREVIEW_CHARS)}…` : plain;
}

const firstLineOf = (text: string): string => text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";

function titleOf(view: TurnView, agentRefs?: ReadonlyMap<string, string>): string {
  const line = firstLineOf(view.userText);
  if (line !== "") return line;
  if (view.assignmentResults.length > 0) {
    const labels = view.assignmentResults.map(result => {
      if (result.session_id === null && typeof result.tool === "string" && result.tool.trim() !== "") {
        return backgroundJobLabel(result.tool);
      }
      const agentRef = result.session_id === null ? undefined : agentRefs?.get(result.session_id);
      return agentRef?.trim() ? agentResultLabel(agentRef) : RailLabel.SubAgent;
    });
    return [...new Set(labels)].join(" · ");
  }
  if (view.trigger !== null) return RailLabel.SubAgent;
  if (view.userMessages.some((message) => message.attachments.length > 0)) return RailLabel.Attachment;
  return RailLabel.Message;
}

function markOf(view: TurnView, title: string): RailMark {
  const final = finalTextOf(view, workOf(view));
  const preview = final === null ? "" : plainOf(final);
  const hasFinal = final !== null && preview !== "";
  return { turnId: view.turnId, title, preview: hasFinal ? preview : view.live ? RailLabel.Working : "", hasFinal };
}

const cache = new WeakMap<TurnView, { readonly mark: RailMark; readonly agentRefs: ReadonlyMap<string, string> | undefined }>();

export function railMarksOf(views: readonly TurnView[], agentRefs?: ReadonlyMap<string, string>): RailMark[] {
  return views.map(view => railMarkOf(view, agentRefs));
}

export function railMarkOf(view: TurnView, agentRefs?: ReadonlyMap<string, string>): RailMark {
  const known = cache.get(view);
  if (known !== undefined && (view.assignmentResults.length === 0 || known.agentRefs === agentRefs)) return known.mark;
  const title = titleOf(view, agentRefs);
  const mark = known?.mark.title === title ? known.mark : markOf(view, title);
  cache.set(view, { mark, agentRefs: view.assignmentResults.length === 0 ? undefined : agentRefs });
  return mark;
}

export const TICK_PITCH = 11;
const MAX_HEIGHT_SHARE = 0.7;
const MIN_TICKS = 3;

export function tickCapacityOf(height: number): number {
  return Math.max(MIN_TICKS, Math.floor((height * MAX_HEIGHT_SHARE) / TICK_PITCH));
}

export function sampleOf(count: number, capacity: number, keep: readonly number[]): number[] {
  if (count <= capacity) return Array.from({ length: count }, (_, at) => at);
  const last = count - 1;
  const sampled = new Set<number>();
  for (let slot = 0; slot < capacity; slot += 1) sampled.add(Math.round((slot * last) / (capacity - 1)));
  const kept = new Set<number>([0, last, ...keep.filter((index) => index >= 0 && index <= last)]);
  for (const index of kept) {
    if (sampled.has(index)) continue;
    sampled.add(index);
    let evict: number | null = null;
    let evictDistance = Number.POSITIVE_INFINITY;
    for (const other of sampled) {
      const distance = Math.abs(other - index);
      if (!kept.has(other) && distance < evictDistance) {
        evict = other;
        evictDistance = distance;
      }
    }
    if (evict !== null) sampled.delete(evict);
  }
  return [...sampled].sort((a, b) => a - b);
}

/** The id a turn's row carries in the thread, which is not always the turn id (a regenerated turn, a first message). */
export type MessageIdOf = (turnId: string) => string;

export function activeIndexesOf(marks: readonly RailMark[], visibleIds: readonly string[], atEnd: boolean, messageIdOf: MessageIdOf): readonly number[] {
  if (marks.length === 0) return [];
  const seen = new Set<number>();
  marks.forEach((mark, index) => {
    if (visibleIds.includes(messageIdOf(mark.turnId))) seen.add(index);
  });
  if (atEnd) seen.add(marks.length - 1);
  if (seen.size === 0) seen.add(0);
  return [...seen].sort((a, b) => a - b);
}

export function activeIndexOf(marks: readonly RailMark[], visibleIds: readonly string[], atEnd: boolean, messageIdOf: MessageIdOf): number {
  return activeIndexesOf(marks, visibleIds, atEnd, messageIdOf)[0] ?? -1;
}
