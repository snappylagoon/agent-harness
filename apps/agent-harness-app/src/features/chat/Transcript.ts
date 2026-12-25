import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { isTerminal, stageOf } from "../../feed/TurnStage";
import { viewOfTranscript } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";


export type Transcript = MethodResult<"sessions.transcript">;
type StoredTurn = Transcript["items"][number];

export const TRANSCRIPT_PAGE = 200;
export const TRANSCRIPT_WINDOW = 30;
export const TRANSCRIPT_STEP = 50;
/** How many of a turn's newest messages a read brings; older ones are paged in (`turns.messages.list`). */
export const TURN_TAIL = 40;
export const MESSAGE_PAGE = 50;
/** A refresh reads newest first in pages of this many turns until it meets the last known ended turn. */
export const REFRESH_PAGE = 5;
/** The newest turns are drawn at their real height at once; older ones may be skipped by the browser until they come near (`content-visibility`). */
export const MEASURED_TURNS = 8;

const settled = (item: StoredTurn): boolean => isTerminal(stageOf(item.turn.state));

export function settledPrefix(before: readonly StoredTurn[]): readonly StoredTurn[] {
  const open = before.findIndex((item) => !settled(item));
  return open === -1 ? before : before.slice(0, open);
}

type Message = StoredTurn["messages"][number];
type ToolCall = StoredTurn["toolCalls"][number];
type MessagePage = MethodResult<"turns.messages.list">;

/** One page of the turns below `cursor` (the newest when null). The items of a page are oldest first; `nextCursor` is the cursor of the next older page, or null at the start. */
const readBefore = (client: AgentClient, sessionId: string, timelineId: string | null, cursor: string | null, limit: number): Promise<Transcript> =>
  client.sessions.transcript({ sessionId, limit, order: "desc", lean: true, tail: TURN_TAIL, ...(timelineId === null ? {} : { timelineId }), ...(cursor === null ? {} : { cursor }) });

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

/** Older messages that were loaded while a read was in flight stay. */
export function keepLoaded(read: Transcript, current: Transcript | undefined): Transcript {
  if (current === undefined || current.timeline.id !== read.timeline.id) return read;
  const held = new Map(current.items.map((item) => [item.turn.id, item] as const));
  return { ...read, items: read.items.map((item) => keptTurn(held.get(item.turn.id), item)) };
}

/** A turn that grew by more than a tail since it was read is paged back to what is held, so it has no hole. */
async function filled(client: AgentClient, sessionId: string, held: StoredTurn | undefined, next: StoredTurn): Promise<StoredTurn> {
  let item = next;
  if (held !== undefined) {
    while (!meets(held, item)) item = withMessagePage(item, await readMessages(client, sessionId, item.turn.id, item.olderBeforeSequence!));
  }
  return keptTurn(held, item);
}

/**
 * The thread is read newest first: the first read is the newest page only, so a long session opens at once, and
 * `nextCursor` of the result says whether older turns are left (`readOlder` reads them as the person scrolls up).
 * A refresh also reads newest first, back to the last known ended turn, and keeps what was loaded.
 */
export async function readTranscript(client: AgentClient, sessionId: string, timelineId: string | null, previous: Transcript | undefined): Promise<Transcript> {
  const known = previous === undefined ? undefined : settledPrefix(previous.items).at(-1);
  if (previous === undefined || known === undefined) return await readBefore(client, sessionId, timelineId, null, TRANSCRIPT_WINDOW);
  const first = await readBefore(client, sessionId, timelineId, null, REFRESH_PAGE);
  if (first.timeline.id !== previous.timeline.id) return await readBefore(client, sessionId, timelineId, null, TRANSCRIPT_WINDOW);
  let news = [...first.items];
  let cursor = first.nextCursor;
  while (cursor !== null && news.length > 0 && news[0]!.turn.depth > known.turn.depth) {
    const page: Transcript = await readBefore(client, sessionId, timelineId, cursor, REFRESH_PAGE);
    news = [...page.items, ...news];
    cursor = page.nextCursor;
  }
  const held = new Map(previous.items.map((item) => [item.turn.id, item] as const));
  const items: StoredTurn[] = [];
  for (const item of news) items.push(await filled(client, sessionId, held.get(item.turn.id), item));
  const from = items[0]?.turn.depth ?? Number.POSITIVE_INFINITY;
  const below = previous.items.filter((item) => item.turn.depth < from);
  return { ...first, items: [...below, ...items], nextCursor: below.length > 0 ? previous.nextCursor : cursor };
}

/** Older turns joined to what is loaded. A page that was read before another one landed adds only the turns that are not there. */
export function withOlder(current: Transcript, older: Transcript): Transcript {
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
