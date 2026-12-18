import { finalTextOf, workOf } from "../../feed/TurnWork";
import type { TurnView } from "../../feed/TurnView";
import { agentResultLabel } from "../subagents/Rows";

// The pure part of the message rail (docs/APP.md, "Message navigation"): one mark per turn, which marks are drawn as ticks, and which mark is active.
// The card state is `MessageRailState.ts`; the drawing is `MessageRailView.tsx`.

export const RailLabel = { Attachment: "Attachment", SubAgent: "Sub-agent result", Message: "Message", Working: "Working…" } as const;

/** What the card of a turn shows and what a pick can reach. */
export type RailMark = {
  readonly turnId: string;
  /** The "You" row: the first non-empty line of what the person said, or a short label when nothing was typed. */
  readonly title: string;
  /** The "Assistant" row: the plain text of the final message; "Working…" while a live turn has none yet; "" when the turn has none. */
  readonly preview: string;
  /** True when the turn has a final message to jump to (the Assistant row is enabled). */
  readonly hasFinal: boolean;
};

const PREVIEW_CHARS = 400;

/** Markdown as plain text for a preview: no fences, marks, link targets or tags; one line of words. */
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
  if (view.delegateResults.length > 0) {
    const labels = view.delegateResults.map(result => {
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

// A stable view and delegate lookup reuse their mark; incoming text recomputes only its own turn.
const cache = new WeakMap<TurnView, { readonly mark: RailMark; readonly agentRefs: ReadonlyMap<string, string> | undefined }>();

/** One mark per turn, in order, including the turns a sub-agent's result started. */
export function railMarksOf(views: readonly TurnView[], agentRefs?: ReadonlyMap<string, string>): RailMark[] {
  return views.map(view => railMarkOf(view, agentRefs));
}

/** The live mark is replaced independently of the stable history marks. */
export function railMarkOf(view: TurnView, agentRefs?: ReadonlyMap<string, string>): RailMark {
  const known = cache.get(view);
  if (known !== undefined && (view.delegateResults.length === 0 || known.agentRefs === agentRefs)) return known.mark;
  const title = titleOf(view, agentRefs);
  const mark = known?.mark.title === title ? known.mark : markOf(view, title);
  cache.set(view, { mark, agentRefs: view.delegateResults.length === 0 ? undefined : agentRefs });
  return mark;
}

/** Each tick's hit height in px: 4.5px of padding either side of a 2px mark. */
export const TICK_PITCH = 11;
const MAX_HEIGHT_SHARE = 0.7;
const MIN_TICKS = 3;

/** How many ticks fit in 70% of the pane's height. */
export function tickCapacityOf(height: number): number {
  return Math.max(MIN_TICKS, Math.floor((height * MAX_HEIGHT_SHARE) / TICK_PITCH));
}

/**
 * The indexes of the marks drawn as ticks: an even sample of `capacity`, always with the first, the last and every index in `keep` (the active, focused and
 * previewed marks). A kept index pushes out its nearest unkept neighbour, so the sample never implies a false start or end of the thread.
 */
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

/** The indexes of the active marks: every turn in view (two turns on the screen light two ticks); at the end of the chat the last turn too; the first mark without any (none without marks). */
export function activeIndexesOf(marks: readonly RailMark[], visibleIds: readonly string[], atEnd: boolean): readonly number[] {
  if (marks.length === 0) return [];
  const seen = new Set<number>();
  marks.forEach((mark, index) => {
    if (visibleIds.includes(mark.turnId)) seen.add(index);
  });
  if (atEnd) seen.add(marks.length - 1);
  if (seen.size === 0) seen.add(0);
  return [...seen].sort((a, b) => a - b);
}

/** The index of the first active mark: the one the keyboard enters on; none (-1) without marks. */
export function activeIndexOf(marks: readonly RailMark[], visibleIds: readonly string[], atEnd: boolean): number {
  return activeIndexesOf(marks, visibleIds, atEnd)[0] ?? -1;
}
