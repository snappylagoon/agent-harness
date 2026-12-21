import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { isTerminal, stageOf } from "../../feed/TurnStage";
import { viewOfTranscript } from "../../feed/TurnView";
import type { TurnView } from "../../feed/TurnView";


export type Transcript = MethodResult<"sessions.transcript">;
type StoredTurn = Transcript["items"][number];

export const TRANSCRIPT_PAGE = 200;
export const TRANSCRIPT_WINDOW = 30;
export const TRANSCRIPT_STEP = 50;

const settled = (item: StoredTurn): boolean => isTerminal(stageOf(item.turn.state));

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

export async function readTranscript(client: AgentClient, sessionId: string, timelineId: string | null, previous: Transcript | undefined): Promise<Transcript> {
  const kept = previous === undefined ? [] : settledPrefix(previous.items);
  if (previous !== undefined && kept.length > 0) {
    // Re-read the last settled turn so post-turn updates (such as manual compaction separators) appear on refresh.
    const cursor = kept.length > 1 ? String(kept[kept.length - 2]!.turn.depth) : null;
    const news = await readPages(client, sessionId, timelineId, cursor);
    if (news.first.timeline.id === previous.timeline.id) {
      const again = new Set(news.items.map((item) => item.turn.id));
      return { ...news.first, items: [...kept.filter((item) => !again.has(item.turn.id)), ...news.items], nextCursor: null };
    }
  }
  const all = await readPages(client, sessionId, timelineId, null);
  return { ...all.first, items: all.items, nextCursor: null };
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
