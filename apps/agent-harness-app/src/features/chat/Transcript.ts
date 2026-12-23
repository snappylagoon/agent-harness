import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { isTerminal, stageOf } from "../../feed/TurnStage";
import { viewOfTranscript } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";


export type Transcript = MethodResult<"sessions.transcript">;
type StoredTurn = Transcript["items"][number];

export const TRANSCRIPT_PAGE = 200;
export const TRANSCRIPT_WINDOW = 30;
export const TRANSCRIPT_STEP = 50;
/** The newest turns are drawn at their real height at once; older ones may be skipped by the browser until they come near (`content-visibility`). */
export const MEASURED_TURNS = 8;

const settled = (item: StoredTurn): boolean => isTerminal(stageOf(item.turn.state));

export function settledPrefix(before: readonly StoredTurn[]): readonly StoredTurn[] {
  const open = before.findIndex((item) => !settled(item));
  return open === -1 ? before : before.slice(0, open);
}

/** Forward pages (oldest first) from `after` to the end: what a refresh needs, a few turns after the last settled one. */
async function readPages(client: AgentClient, sessionId: string, timelineId: string | null, after: string | null): Promise<{ readonly first: Transcript; readonly items: StoredTurn[] }> {
  const items: StoredTurn[] = [];
  let first: Transcript | null = null;
  let cursor = after;
  do {
    const page: Transcript = await client.sessions.transcript({ sessionId, limit: TRANSCRIPT_PAGE, lean: true, ...(timelineId === null ? {} : { timelineId }), ...(cursor === null ? {} : { cursor }) });
    first ??= page;
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return { first, items };
}

/** One page of the turns below `cursor` (the newest when null), newest page first. The items of a page are oldest first; `nextCursor` is the cursor of the next older page, or null at the start. */
const readBefore = (client: AgentClient, sessionId: string, timelineId: string | null, cursor: string | null, limit: number): Promise<Transcript> =>
  client.sessions.transcript({ sessionId, limit, order: "desc", lean: true, ...(timelineId === null ? {} : { timelineId }), ...(cursor === null ? {} : { cursor }) });

/**
 * The thread is read newest first: the first read is the newest page only, so a long session opens at once, and
 * `nextCursor` of the result says whether older turns are left (`readOlder` reads them as the person scrolls up).
 * A refresh keeps what was loaded and reads forward again from the last settled turn.
 */
export async function readTranscript(client: AgentClient, sessionId: string, timelineId: string | null, previous: Transcript | undefined): Promise<Transcript> {
  const kept = previous === undefined ? [] : settledPrefix(previous.items);
  if (previous !== undefined && kept.length > 0) {
    // Re-read the last settled turn so post-turn updates (such as manual compaction separators) appear on refresh.
    const cursor = kept.length > 1 ? String(kept[kept.length - 2]!.turn.depth) : String(kept[0]!.turn.depth - 1);
    const news = await readPages(client, sessionId, timelineId, cursor);
    if (news.first.timeline.id === previous.timeline.id) {
      const again = new Set(news.items.map((item) => item.turn.id));
      return { ...news.first, items: [...kept.filter((item) => !again.has(item.turn.id)), ...news.items], nextCursor: previous.nextCursor };
    }
  }
  return await readBefore(client, sessionId, timelineId, null, TRANSCRIPT_WINDOW);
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
