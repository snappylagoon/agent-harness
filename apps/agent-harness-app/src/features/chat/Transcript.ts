import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { isTerminal, stageOf } from "../../feed/TurnStage";
import { viewOfTranscript } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";

// How the chat reads and shows the stored turns of a session when it opens.
//
// Read: `sessions.transcript` is paged by whole turns (200 at most), so the thread is the pages in a row until `nextCursor` is null: a long
// session is shown whole, not cut at the first page. A read that has the turns of an earlier read starts after the last settled one (a turn
// that ended is never written again), so a refresh after a change costs the news and not the session.
//
// Shown: only the newest `TRANSCRIPT_WINDOW` turns are drawn at first, and "Show earlier turns" draws `TRANSCRIPT_STEP` more. React renders every card it is
// given, which is what a long session cost (about 28 ms a turn in the happy-dom bench, `tests/app/SessionLoadDom.test.tsx`); the rest is in the page's data, and
// the person is told how many turns are above.

export type Transcript = MethodResult<"sessions.transcript">;
type StoredTurn = Transcript["items"][number];

/** Turns a page asks for: the most the host gives. */
export const TRANSCRIPT_PAGE = 200;
/** Turns drawn when a session opens, and how many more each press of "Show earlier turns" draws. */
export const TRANSCRIPT_WINDOW = 30;
export const TRANSCRIPT_STEP = 50;

const settled = (item: StoredTurn): boolean => isTerminal(stageOf(item.turn.state));

/** The items of `before` that a read need not repeat: those up to the last one before the first turn that is still going. */
export function settledPrefix(before: readonly StoredTurn[]): readonly StoredTurn[] {
  const open = before.findIndex((item) => !settled(item));
  return open === -1 ? before : before.slice(0, open);
}

async function readPages(client: AgentClient, sessionId: string, timelineId: string | null, after: string | null): Promise<{ readonly first: Transcript; readonly items: StoredTurn[] }> {
  const items: StoredTurn[] = [];
  let first: Transcript | null = null;
  let cursor = after;
  do {
    const page: Transcript = await client.sessions.transcript({ sessionId, limit: TRANSCRIPT_PAGE, ...(timelineId === null ? {} : { timelineId }), ...(cursor === null ? {} : { cursor }) });
    first ??= page;
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return { first, items };
}

/**
 * The whole thread of a timeline (the session's active one when `timelineId` is null), reusing what `previous` already holds. When the host answers
 * with another timeline than the one `previous` came from (the active one changed), nothing of it is kept and the thread is read from the start.
 */
export async function readTranscript(client: AgentClient, sessionId: string, timelineId: string | null, previous: Transcript | undefined): Promise<Transcript> {
  const kept = previous === undefined ? [] : settledPrefix(previous.items);
  if (previous !== undefined && kept.length > 0) {
    const news = await readPages(client, sessionId, timelineId, String(kept[kept.length - 1]!.turn.depth));
    if (news.first.timeline.id === previous.timeline.id) {
      // an item of the news replaces the one it repeats
      const again = new Set(news.items.map((item) => item.turn.id));
      return { ...news.first, items: [...kept.filter((item) => !again.has(item.turn.id)), ...news.items], nextCursor: null };
    }
  }
  const all = await readPages(client, sessionId, timelineId, null);
  return { ...all.first, items: all.items, nextCursor: null };
}

const views = new WeakMap<object, TurnView>();

/** The chat's view of a stored turn, made once per item: a refetch that keeps an item's identity keeps its view's, so a card whose turn did not change does not render again. */
export function viewOfStored(item: StoredTurn): TurnView {
  let view = views.get(item);
  if (view === undefined) {
    view = viewOfTranscript(item);
    views.set(item, view);
  }
  return view;
}

/** How many of `count` turns are left above the newest `size`: the turns the window does not draw. */
export const hiddenTurns = (count: number, size: number): number => Math.max(0, count - size);

/** The window after "Show earlier turns". */
export const widenedWindow = (size: number): number => size + TRANSCRIPT_STEP;
