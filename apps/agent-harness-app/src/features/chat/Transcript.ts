import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { isTerminal } from "../../feed/TurnStage";
import { viewOfTranscript, withStoredContext } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";


export type Transcript = MethodResult<"sessions.transcript">;
type StoredTurn = Transcript["items"][number] & { readonly paged?: boolean; readonly pendingView?: TurnView };

export const TRANSCRIPT_WINDOW = 5;
export const TRANSCRIPT_STEP = 10;
/** The server also returns the trigger outside this per-turn limit. */
export const TURN_TAIL = 5;
export const MESSAGE_PAGE = 10;
export const MEASURED_TURNS = TRANSCRIPT_WINDOW;

type Message = StoredTurn["messages"][number];
type ToolCall = StoredTurn["toolCalls"][number];
type MessagePage = MethodResult<"turns.messages.list">;

/** One page of the turns below `cursor` (the newest when null). The items of a page are oldest first; `nextCursor` is the cursor of the next older page, or null at the start. */
const readBefore = (client: AgentClient, sessionId: string, timelineId: string | null, cursor: string | null, limit: number, signal?: AbortSignal): Promise<Transcript> =>
  client.sessions.transcript({ sessionId, limit, order: "desc", lean: true, tail: TURN_TAIL, ...(timelineId === null ? {} : { timelineId }), ...(cursor === null ? {} : { cursor }) }, signal ? { signal } : undefined);

const readMessages = (client: AgentClient, sessionId: string, turnId: string, before: number): Promise<MessagePage> =>
  client.turns.messages.list({ sessionId, turnId, beforeSequence: before, limit: MESSAGE_PAGE, lean: true });

const mergedMessages = (older: readonly Message[], newer: readonly Message[]): Message[] =>
  [...new Map([...older, ...newer].map((one) => [one.id, one] as const)).values()].sort((a, b) => a.sequence - b.sequence);

const mergedCalls = (older: readonly ToolCall[], newer: readonly ToolCall[]): ToolCall[] =>
  [...new Map([...older, ...newer].map((one) => [`${one.turnId} ${one.callId}`, one] as const)).values()];

/** A turn with one older page laid under it. */
export function withMessagePage(item: StoredTurn, page: MessagePage): StoredTurn {
  return { ...item, messages: mergedMessages(page.messages, item.messages), toolCalls: mergedCalls(page.toolCalls, item.toolCalls), separators: page.separators, olderBeforeSequence: page.olderBeforeSequence, paged: true } as StoredTurn;
}

/** True when `held` reaches up to the oldest message of `next`'s newest page, so the two leave no hole. */
const meets = (held: StoredTurn, next: StoredTurn): boolean => next.olderBeforeSequence == null || held.messages.some((one) => one.sequence >= next.olderBeforeSequence!);

/** A turn read again, keeping the older messages already loaded. What the new read holds is taken from it. */
export function keptTurn(held: StoredTurn | undefined, next: StoredTurn): StoredTurn {
  const cut = next.olderBeforeSequence;
  if (held === undefined || cut == null) return next;
  const fresh = new Set(next.messages.map((one) => one.id));
  const below = held.messages.filter((one) => one.sequence < cut && !fresh.has(one.id));
  if (below.length === 0) return next;
  const olderBeforeSequence = meets(held, next) ? (held.olderBeforeSequence ?? null) : cut;
  return { ...next, messages: mergedMessages(below, next.messages), toolCalls: mergedCalls(held.toolCalls, next.toolCalls), olderBeforeSequence, paged: true } as StoredTurn;
}

/** Preserve only explicit expansions on the same timeline, never fetch a gap on refresh. */
export function keepLoaded(read: Transcript, current: Transcript | undefined): Transcript {
  if (current === undefined || current.timeline.id !== read.timeline.id) return read;
  const held = new Map(current.items.map(item => [item.turn.id, item] as const));
  const items = read.items.map(item => {
    const old = held.get(item.turn.id);
    return old && (old as { paged?: boolean }).paged && meets(old, item) ? keptTurn(old, item) : item;
  });
  const start = current.items.findIndex(item => item.turn.id === items[0]?.turn.id);
  if (current.items.length <= TRANSCRIPT_WINDOW || start <= 0 || !read.nextCursor) return { ...read, items };
  return { ...read, items: [...current.items.slice(0, start), ...items], nextCursor: current.nextCursor };
}

/** A cold open and a refresh each take one bounded request, even after a long absence. */
export async function readTranscript(client: AgentClient, sessionId: string, timelineId: string | null, previous: Transcript | undefined, signal?: AbortSignal): Promise<Transcript> {
  const page = await readBefore(client, sessionId, timelineId, null, TRANSCRIPT_WINDOW, signal);
  return keepLoaded(page, previous);
}

/** Keep the rendered result available even if the user switches chats before
 * the server returns the canonical message IDs and paging cursor. */
export function cacheCompletion(current: Transcript, view: TurnView): Transcript {
  const last = current.items.at(-1);
  if (!last || last.turn.id !== view.turnId || last.turn.endedAt != null || !isTerminal(view.state)) return current;
  const row: StoredTurn = { ...last, pendingView: withStoredContext(view, viewOfStored(last)) };
  return { ...current, items: [...current.items.slice(0, -1), row] };
}

// Only replace the tip or append its direct child. A branch switch, missing
// predecessor or overlapping queued turns needs a bounded resync.
export function mergeTip(current: Transcript, page: Transcript): Transcript | null {
  const last: StoredTurn | undefined = current.items.at(-1);
  const tip = page.items[0];
  if (!last || !tip || page.timeline.id !== current.timeline.id) return null;
  if (last.turn.id === tip.turn.id) {
    if ((tip.turn.lastAppliedSeq ?? 0) < (last.turn.lastAppliedSeq ?? 0)) return current;
    if ((last.turn.endedAt != null || last.pendingView) && tip.turn.endedAt == null) return current;
    const updated = last.paged ? keptTurn(last, tip) : tip;
    return { ...page, items: [...current.items.slice(0, -1), updated], nextCursor: current.nextCursor };
  }
  if (tip.turn.parentTurnId !== last.turn.id || tip.turn.depth !== last.turn.depth + 1 || last.turn.endedAt == null) return null;
  return { ...page, items: [...current.items, tip], nextCursor: current.nextCursor };
}

export async function refreshTranscript(client: AgentClient, sessionId: string, timelineId: string | null, cached: () => Transcript | undefined, signal: AbortSignal): Promise<Transcript> {
  const previous = cached();
  if (previous) {
    const page = await readBefore(client, sessionId, timelineId, null, 1, signal);
    const latest = cached();
    if (latest === previous && !latest.items.length && page.nextCursor == null) return page;
    const merged = latest && mergeTip(latest, page);
    if (merged) return merged;
  }
  return keepLoaded(await readTranscript(client, sessionId, timelineId, undefined, signal), cached());
}

/** Older turns joined to what is loaded. A page that was read before another one landed adds only the turns that are not there. */
export function withOlder(current: Transcript, older: Transcript): Transcript {
  if (current.timeline.id !== older.timeline.id) return current;
  const have = new Set(current.items.map((item) => item.turn.id));
  const oldest = current.items[0]?.turn.depth ?? Number.POSITIVE_INFINITY;
  const gain = older.items.filter((item) => !have.has(item.turn.id));
  return { ...current, items: [...gain, ...current.items], nextCursor: (older.items[0]?.turn.depth ?? oldest) < oldest ? older.nextCursor : current.nextCursor };
}

export async function readOlder(client: AgentClient, sessionId: string, timelineId: string | null, current: Transcript): Promise<Transcript> {
  if (current.nextCursor === null) return current;
  return withOlder(current, await readBefore(client, sessionId, timelineId, current.nextCursor, TRANSCRIPT_STEP));
}

const views = new WeakMap<object, TurnView>();

export function viewOfStored(item: StoredTurn): TurnView {
  if (item.pendingView) return item.pendingView;
  let view = views.get(item);
  if (view === undefined) {
    view = viewOfTranscript(item);
    views.set(item, view);
  }
  return view;
}

export const hiddenTurns = (count: number, size: number): number => Math.max(0, count - size);

export const widenedWindow = (size: number): number => size + TRANSCRIPT_STEP;

/** One older page of one turn, as a change to apply to the thread. A page another read overtook changes nothing. */
export async function readOlderMessages(client: AgentClient, sessionId: string, turnId: string, before: number): Promise<(current: Transcript) => Transcript> {
  const page = await readMessages(client, sessionId, turnId, before);
  return (current) => ({ ...current, items: current.items.map((item) => (item.turn.id === turnId && item.olderBeforeSequence === before ? withMessagePage(item, page) : item)) });
}
