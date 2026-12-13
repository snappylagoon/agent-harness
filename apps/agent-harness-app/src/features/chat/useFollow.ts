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
  | { readonly type: "failed"; readonly turnId: string; readonly message: string }
  | { readonly type: "clear" };

const idle: State = { turnId: null, live: null, error: null };

export function followReducer(state: State, action: Action): State {
  switch (action.type) {
    case "begin":
      return { turnId: action.turnId, live: emptyLiveTurn(action.userText, action.turnId), error: null };
    case "line":
      return state.turnId !== action.turnId || state.live === null ? state : { ...state, live: reduceFeed(state.live, action.line) };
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
      stop.current = () => {
        stopped = true;
        void stream.close();
      };
      const fail = (message: string): void => {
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
            ended = ended || feed.e["kind"] === FeedKind.feedEnd;
            dispatch({ type: "line", turnId, line: feed });
          }
          if (stopped) {
            return;
          }
          if (ended) {
            onEnded?.();
          } else {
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
