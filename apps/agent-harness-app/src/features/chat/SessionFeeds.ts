import type { AgentClient } from "@agent-harness/client-sdk";


const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 30_000;
const SESSION_EVENTS = ["session.*"];

export type SessionFeedChange = { readonly kind?: string; readonly change?: string };
type Holder = (change?: SessionFeedChange) => void;
type Feed = { readonly holders: Set<Holder>; readonly stop: () => void };

const feeds = new Map<AgentClient, Map<string, Feed>>();

function startFeed(client: AgentClient, sessionId: string, holders: Set<Holder>): () => void {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let after: string | null = null;
  let attempt = 0;
  const notify = (change?: SessionFeedChange): void => {
    for (const holder of [...holders]) {
      holder(change);
    }
  };
  const open = async (): Promise<void> => {
    try {
      if (after === null) {
        after = String((await client.events.read({ types: SESSION_EVENTS, limit: 1 })).head);
      }
      const stream = client.sessions.watch({ sessionId, after }, { signal: abort.signal, onReconnected: () => notify() });
      try {
        for await (const change of stream) {
          attempt = 0;
          notify("kind" in change && change.kind === "gap" ? undefined : (change as SessionFeedChange));
        }
      } finally {
        after = stream.cursor ?? after;
      }
    } catch {
    }
    if (!abort.signal.aborted) {
      attempt += 1;
      timer = setTimeout(() => void open(), Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** Math.min(attempt - 1, 5)));
    }
  };
  void open();
  return () => {
    abort.abort();
    clearTimeout(timer);
  };
}

export function acquireSessionFeed(client: AgentClient, sessionId: string, onChange: Holder): () => void {
  let byId = feeds.get(client);
  if (byId === undefined) {
    byId = new Map();
    feeds.set(client, byId);
  }
  let feed = byId.get(sessionId);
  if (feed === undefined) {
    const holders = new Set<Holder>();
    feed = { holders, stop: startFeed(client, sessionId, holders) };
    byId.set(sessionId, feed);
  }
  const holder: Holder = (change) => onChange(change);
  feed.holders.add(holder);
  const mine = feed;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    mine.holders.delete(holder);
    if (mine.holders.size === 0 && byId.get(sessionId) === mine) {
      mine.stop();
      byId.delete(sessionId);
      if (byId.size === 0) {
        feeds.delete(client);
      }
    }
  };
}

export const sessionFeedCount = (sessionId: string): number => [...feeds.values()].filter((byId) => byId.has(sessionId)).length;

export function resetSessionFeeds(): void {
  for (const byId of feeds.values()) {
    for (const feed of byId.values()) {
      feed.stop();
    }
  }
  feeds.clear();
}
