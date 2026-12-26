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
  | { readonly type: "begin"; readonly turnId: string; readonly timelineId: string | null; readonly userText: string; readonly baseline?: StoredBaseline | undefined }
  | { readonly type: "line"; readonly turnId: string; readonly line: FeedLine }
  | { readonly type: "lines"; readonly turnId: string; readonly lines: readonly FeedLine[] }
  | { readonly type: "release"; readonly turnId: string }
  | { readonly type: "failed"; readonly turnId: string; readonly message: string }
  | { readonly type: "clear" };

const idle: State = { turnId: null, timelineId: null, live: null, shown: shownLive, error: null };

const advanced = (state: State, live: LiveTurn): State => ({ ...state, live, shown: shownAfter(state.shown, live) });

export function followReducer(state: State, action: Action): State {
  switch (action.type) {
    case "begin":
      return { turnId: action.turnId, timelineId: action.timelineId, live: emptyLiveTurn(action.userText, action.turnId), shown: shownFrom(action.baseline), error: null };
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
  follow(turnId: string, userText: string, onEnded?: () => void, onFailed?: () => void, onContextChanged?: () => void, timelineId?: string | null, baseline?: StoredBaseline): void;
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
  FeedKind.turnEnded,
  FeedKind.turnPersisted,
  FeedKind.turnSuspended,
  FeedKind.toolApprovalRequested,
  FeedKind.askRequested,
]);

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
    (turnId: string, userText: string, onEnded?: () => void, onFailed?: () => void, onContextChanged?: () => void, timelineId: string | null = null, baseline?: StoredBaseline) => {
      stop.current?.();
      dispatch({ type: "begin", turnId, timelineId, userText, baseline });
      const stream = client.turns.follow({ sessionId, turnId });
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
      };
      stop.current = () => {
        stopped = true;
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
        try {
          for await (const line of stream) {
            if (stopped) {
              return;
            }
            const feed = line as unknown as FeedLine;
            queued.push(feed);
            const kind = feed.e["kind"];
            if (kind === FeedKind.modelGenerated || kind === FeedKind.turnSeparator) {
              onContextChanged?.();
            }
            if (kind === FeedKind.feedEnd && !ended) {
              ended = true;
              flush();
              onEnded?.();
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
    [client, sessionId, dispatch, stop],
  );

  useEffect(() => () => stop.current?.(), [stop]);

  return { ...state, holding: state.shown.kind === ShownKind.Stored, follow, clear };
}
