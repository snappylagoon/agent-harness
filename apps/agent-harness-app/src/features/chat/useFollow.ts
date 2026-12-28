import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import { assertNever } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";

import { FeedKind } from "../../feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "../../feed/Reducer";
import type { FeedLine, LiveTurn } from "../../feed/Reducer";
import { HOLD_MAX_MS, ShownKind, shownAfter, shownFrom, shownLive } from "./CatchUp";
import type { Shown, StoredBaseline } from "./CatchUp";
import { browserFrames } from "./Frame";
import type { FrameHandle } from "./Frame";


type State = { readonly turnId: string | null; readonly timelineId: string | null; readonly live: LiveTurn | null; readonly shown: Shown; readonly error: string | null };

type Action =
  | { readonly type: "begin"; readonly turnId: string; readonly timelineId: string | null; readonly userText: string; readonly baseline?: StoredBaseline | undefined; readonly resume?: LiveTurn | undefined }
  | { readonly type: "line"; readonly turnId: string; readonly line: FeedLine }
  | { readonly type: "lines"; readonly turnId: string; readonly lines: readonly FeedLine[] }
  | { readonly type: "release"; readonly turnId: string }
  | { readonly type: "failed"; readonly turnId: string; readonly message: string }
  | { readonly type: "clear" };

const idle: State = { turnId: null, timelineId: null, live: null, shown: shownLive, error: null };

const advanced = (state: State, live: LiveTurn): State => ({ ...state, live, shown: shownAfter(state.shown, live) });

export function followReducer(state: State, action: Action): State {
  switch (action.type) {
    case "begin": {
      const resumed = action.resume?.turnId === action.turnId ? action.resume : undefined;
      const shown = shownFrom(action.baseline);
      return {
        turnId: action.turnId, timelineId: action.timelineId,
        live: resumed ?? emptyLiveTurn(action.userText, action.turnId),
        shown: resumed ? shownAfter(shown, resumed) : shown, error: null,
      };
    }
    case "line":
      return state.turnId !== action.turnId || state.live === null ? state : advanced(state, reduceFeed(state.live, action.line));
    case "lines":
      return state.turnId !== action.turnId || state.live === null ? state : advanced(state, action.lines.reduce(reduceFeed, state.live));
    case "release":
      return state.turnId !== action.turnId || state.shown.kind === ShownKind.Live ? state : { ...state, shown: shownLive };
    case "failed":
      return state.turnId === action.turnId ? { ...state, live: null, error: action.message } : state;
    case "clear":
      return idle;
    default:
      return assertNever(action, "follow action");
  }
}

export type Follower = {
  readonly turnId: string | null;
  /** The timeline the followed turn began on, when the caller knows it: a stream into another timeline is not this one's. */
  readonly timelineId: string | null;
  readonly live: LiveTurn | null;
  /** The stored turn is still the one to draw: the replay has not reached it yet. */
  readonly holding: boolean;
  readonly error: string | null;
  follow(turnId: string, userText: string, onEnded?: (turn: LiveTurn) => void, onFailed?: () => void, onContextChanged?: (turnId: string, event: FeedLine["e"]) => void, timelineId?: string | null, baseline?: StoredBaseline): void;
  clear(turnId: string): void;
};


function createFollowState() {
  let state = idle;
  let background = idle;
  const listeners = new Set<() => void>();
  return {
    stop: { current: null as (() => void) | null },
    getSnapshot: (): State => state,
    getBackgroundSnapshot: (): State => background,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispatch: (action: Action): void => {
      const next = followReducer(state, action);
      if (next === state) return;
      state = next;
      if (background.turnId !== state.turnId || background.error !== state.error || background.shown.kind !== state.shown.kind ||
          (background.live === null) !== (state.live === null) ||
          background.live?.state !== state.live?.state || background.live?.ended !== state.live?.ended) background = state;
      for (const listener of listeners) listener();
    },
  };
}

const IMMEDIATE_FLUSH_KINDS = new Set<unknown>([
  FeedKind.runtimeUpdated,
  FeedKind.turnEnded,
  FeedKind.turnPersisted,
  FeedKind.turnSuspended,
  FeedKind.toolApprovalRequested,
  FeedKind.askRequested,
]);

// Only a reduced feed snapshot has an exact cursor. A stored message window
// may omit deltas. Keep snapshots in memory within the owning connection.
const snapshots = new WeakMap<AgentClient, Map<string, LiveTurn>>();
const SNAPSHOT_LIMIT = 5;

function snapshotsOf(client: AgentClient): Map<string, LiveTurn> {
  const prior = snapshots.get(client);
  if (prior) return prior;
  const cache = new Map<string, LiveTurn>();
  snapshots.set(client, cache);
  return cache;
}

export function useFollow(client: AgentClient, sessionId: string, visible = true): Follower {
  const store = useMemo(createFollowState, [client, sessionId]);
  const state = useSyncExternalStore(store.subscribe, visible ? store.getSnapshot : store.getBackgroundSnapshot);
  const dispatch = store.dispatch;
  const stop = store.stop;

  const clear = useCallback((turnId: string) => {
    if (store.getSnapshot().turnId !== turnId) return;
    stop.current?.();
    stop.current = null;
    dispatch({ type: "clear" });
  }, [dispatch, store, stop]);

  const follow = useCallback(
    (turnId: string, userText: string, onEnded?: (turn: LiveTurn) => void, onFailed?: () => void, onContextChanged?: (turnId: string, event: FeedLine["e"]) => void, timelineId: string | null = null, baseline?: StoredBaseline) => {
      stop.current?.();
      const cache = snapshotsOf(client);
      const key = JSON.stringify([sessionId, turnId]);
      const resume = cache.get(key);
      cache.delete(key);
      dispatch({ type: "begin", turnId, timelineId, userText, baseline, resume });
      const stream = client.turns.follow({ sessionId, turnId, ...(resume ? { after: String(resume.lastSeq) } : {}) });
      let contextEvent: FeedLine["e"] | undefined;
      let contextSeq = Math.max(resume?.lastSeq ?? 0, baseline?.cursor ?? 0);
      let stopped = false;
      let queued: FeedLine[] = [];
      let frame: FrameHandle | undefined;
      const hold = baseline === undefined ? undefined : setTimeout(() => dispatch({ type: "release", turnId }), HOLD_MAX_MS);
      const flush = (): void => {
        if (frame !== undefined) { browserFrames.cancel(frame); frame = undefined; }
        if (queued.length === 0) return;
        const lines = queued;
        queued = [];
        dispatch({ type: "lines", turnId, lines });
        if (contextEvent) {
          onContextChanged?.(turnId, contextEvent);
          contextEvent = undefined;
        }
      };
      stop.current = () => {
        if (stopped) return;
        stopped = true;
        const live = store.getSnapshot().live;
        if (live && !live.ended && !live.gap && live.lastSeq > 0 && live.turnId === turnId) {
          cache.set(key, live);
          if (cache.size > SNAPSHOT_LIMIT) cache.delete(cache.keys().next().value!);
        }
        clearTimeout(hold);
        if (frame !== undefined) browserFrames.cancel(frame);
        void stream.close();
      };
      const fail = (message: string): void => {
        flush();
        dispatch({ type: "failed", turnId, message });
        onFailed?.();
      };
      void (async () => {
        let ended = false;
        let replayed = 0;
        try {
          for await (const line of stream) {
            if (stopped) {
              return;
            }
            const feed = line as unknown as FeedLine;
            queued.push(feed);
            const kind = feed.e["kind"];
            const seq = feed.e["seq"];
            const replaying = baseline !== undefined && typeof seq === "number" && seq <= baseline.cursor;
            if (replaying && ++replayed % 64 === 0) {
              // Give input and shell requests a turn even with a buffered feed.
              await new Promise(resolve => setTimeout(resolve, 0));
              if (stopped) return;
            }
            if (typeof seq !== "number" || seq > contextSeq) {
              if (typeof seq === "number") contextSeq = seq;
              if (kind === FeedKind.runtimeUpdated || kind === FeedKind.modelGenerated || kind === FeedKind.turnSeparator) {
                contextEvent = feed.e;
              }
            }
            if (kind === FeedKind.feedEnd && !ended) {
              ended = true;
              flush();
              const final = store.getSnapshot().live;
              if (final?.turnId === turnId) onEnded?.(final);
              continue;
            }
            if (IMMEDIATE_FLUSH_KINDS.has(kind)) {
              flush();
              continue;
            }
            frame ??= browserFrames.schedule(flush);
          }
          if (stopped) {
            return;
          }
          flush();
          if (!ended) {
            fail("the live view of the turn stopped before it ended");
          }
        } catch (error) {
          if (!stopped) {
            fail(error instanceof Error ? error.message : String(error));
          }
        }
      })();
    },
    [client, sessionId, dispatch, stop, store],
  );

  useEffect(() => () => stop.current?.(), [stop]);

  return { ...state, holding: state.shown.kind === ShownKind.Stored, follow, clear };
}
