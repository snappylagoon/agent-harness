import type { AgentClient } from "@agent-harness/client-sdk";

// One `sessions.watch` subscription per (client, session id), shared by every holder (a chat pane, a strip, a badge). Panes of a dock each hold their
// own session and keep streaming while another pane has focus, so a feed lives as long as any holder does and fans every change to all of them.
// The first open reads the head of the log and watches `after` it, so a change committed in between is replayed, not lost; a reopen (after the stream
// ended or failed, with a growing pause) resumes after the last cursor. A holder is also told for a `gap` item and when the SDK reconnects. A host
// with no such stream (an older one) is no error: the page then shows the new turn at the next refetch.

const FIRST_PAUSE_MS = 1_000;
const LONGEST_PAUSE_MS = 30_000;
const SESSION_EVENTS = ["session.*"];

type Feed = { readonly holders: Set<() => void>; readonly stop: () => void };

const feeds = new Map<AgentClient, Map<string, Feed>>();

function startFeed(client: AgentClient, sessionId: string, holders: Set<() => void>): () => void {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let after: string | null = null;
  let attempt = 0;
  const notify = (): void => {
    for (const holder of [...holders]) {
      holder();
    }
  };
  const open = async (): Promise<void> => {
    try {
      if (after === null) {
        after = String((await client.events.read({ types: SESSION_EVENTS, limit: 1 })).head);
      }
      const stream = client.sessions.watch({ sessionId, after }, { signal: abort.signal, onReconnected: notify });
      try {
        for await (const _change of stream) {
          void _change;
          attempt = 0;
          notify();
        }
      } finally {
        after = stream.cursor ?? after;
      }
    } catch {
      // an older host, or a transport with no stream: the next refetch covers it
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

/** Hold the feed of a session: `onChange` runs for each change of it. The returned function releases the hold; the last release closes the stream. */
export function acquireSessionFeed(client: AgentClient, sessionId: string, onChange: () => void): () => void {
  let byId = feeds.get(client);
  if (byId === undefined) {
    byId = new Map();
    feeds.set(client, byId);
  }
  let feed = byId.get(sessionId);
  if (feed === undefined) {
    const holders = new Set<() => void>();
    feed = { holders, stop: startFeed(client, sessionId, holders) };
    byId.set(sessionId, feed);
  }
  // a holder is its own entry even when the same function is passed twice
  const holder = (): void => onChange();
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

/** How many feeds are open for a session id (over all clients): the tests. */
export const sessionFeedCount = (sessionId: string): number => [...feeds.values()].filter((byId) => byId.has(sessionId)).length;

/** Close every feed (the tests). */
export function resetSessionFeeds(): void {
  for (const byId of feeds.values()) {
    for (const feed of byId.values()) {
      feed.stop();
    }
  }
  feeds.clear();
}
