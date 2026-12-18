import { useCallback, useEffect, useReducer, useRef } from "react";

import { assertNever } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";

import { FeedKind } from "../../feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "../../feed/Reducer";
import type { FeedLine, LiveTurn } from "../../feed/Reducer";

// Follow one turn's feed (`turns.follow`) and keep its live view. The SDK's stream already reconnects and resumes with no gap and no
// duplicate; the reducer also drops a line at or below the last seq, so a second guard costs nothing. A feed that FAILS (the stream throws, or ends
// before `feed.end`) clears the live view at once: the stored turn is what the page shows then (`onFailed` reads it again), never a finished
// turn drawn as still running. `turnId` is kept so the page does not start following the same turn again in a loop.

type State = { readonly turnId: string | null; readonly live: LiveTurn | null; readonly error: string | null };

type Action =
  | { readonly type: "begin"; readonly turnId: string; readonly userText: string }
  | { readonly type: "line"; readonly turnId: string; readonly line: FeedLine }
  | { readonly type: "lines"; readonly turnId: string; readonly lines: readonly FeedLine[] }
  | { readonly type: "failed"; readonly turnId: string; readonly message: string }
  | { readonly type: "clear" };

const idle: State = { turnId: null, live: null, error: null };

export function followReducer(state: State, action: Action): State {
  switch (action.type) {
    case "begin":
      return { turnId: action.turnId, live: emptyLiveTurn(action.userText, action.turnId), error: null };
    case "line":
      return state.turnId !== action.turnId || state.live === null ? state : { ...state, live: reduceFeed(state.live, action.line) };
    case "lines":
      return state.turnId !== action.turnId || state.live === null ? state : { ...state, live: action.lines.reduce(reduceFeed, state.live) };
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
  readonly live: LiveTurn | null;
  readonly error: string | null;
  /** Start following `turnId`; whatever was followed before is dropped. `onEnded` runs after the last line, `onFailed` when the feed failed (the live view is already cleared). */
  follow(turnId: string, userText: string, onEnded?: () => void, onFailed?: () => void): void;
  /** Forget the live view (after the stored transcript has it). */
  clear(): void;
};

/** The pause that joins the lines of one burst into one render: about one frame. A timer, not `requestAnimationFrame`, which a hidden window pauses (the stream would stall) and a test environment fires at once. */
export const FRAME_MS = 16;
const nextFrame = (run: () => void): number => setTimeout(run, FRAME_MS) as unknown as number;
const cancelFrame = (id: number): void => clearTimeout(id);

export function useFollow(client: AgentClient, sessionId: string): Follower {
  const [state, dispatch] = useReducer(followReducer, idle);
  const stop = useRef<(() => void) | null>(null);

  const clear = useCallback(() => {
    stop.current?.();
    stop.current = null;
    dispatch({ type: "clear" });
  }, []);

  const follow = useCallback(
    (turnId: string, userText: string, onEnded?: () => void, onFailed?: () => void) => {
      stop.current?.();
      dispatch({ type: "begin", turnId, userText });
      const stream = client.turns.follow({ sessionId, turnId });
      let stopped = false;
      // The lines of a frame are folded in ONE dispatch (a delta is a few characters; a render per delta is far more than the screen can draw). The end of the feed folds what is left first.
      let queued: FeedLine[] = [];
      let frame: number | undefined;
      const flush = (): void => {
        if (frame !== undefined) { cancelFrame(frame); frame = undefined; }
        if (queued.length === 0) return;
        const lines = queued;
        queued = [];
        dispatch({ type: "lines", turnId, lines });
      };
      stop.current = () => {
        stopped = true;
        if (frame !== undefined) cancelFrame(frame);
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
            if (feed.e["kind"] === FeedKind.feedEnd && !ended) {
              // the end line is the end: hand off now, do not wait for the stream to close
              ended = true;
              flush();
              onEnded?.();
              continue;
            }
            frame ??= nextFrame(flush);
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
    [client, sessionId],
  );

  // leaving the session ends the subscription; the turn itself keeps running on the server
  useEffect(() => () => stop.current?.(), []);

  return { ...state, follow, clear };
}
