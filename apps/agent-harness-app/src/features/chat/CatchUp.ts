import type { LiveTurn, ToolStatus } from "../../feed/Reducer";
import type { TurnView } from "../../feed/TurnView";

/**
 * Opening a running or waiting turn: the stored turn stays on screen while the feed replays from its first line off screen.
 * Resuming the feed from the turn's `last_applied_seq` is not safe: deltas are never stored (a commit event of a side
 * operation can move the number into the middle of a reply), the messages are read after the turn row and may be newer,
 * and text parts have no identity to drop a repeat by.
 *
 * | shown  | event                                              | next   |
 * |--------|----------------------------------------------------|--------|
 * | (new)  | begin, no stored parts                             | live   |
 * | (new)  | begin, stored parts                                | stored |
 * | stored | lines, the replay does not cover yet               | stored |
 * | stored | lines, it covers, or gap, or a new ask             | live   |
 * | stored | release (HOLD_MAX_MS passed)                       | live   |
 * | live   | lines, release                                     | live   |
 */
export const ShownKind = { Stored: "stored", Live: "live" } as const;

/** A replay that never covers (the two views disagree) must not freeze the turn on screen. */
export const HOLD_MAX_MS = 5_000;

export type StoredBaseline = {
  /** The turn's `last_applied_seq`: the stored turn holds every journaled event up to it. */
  readonly cursor: number;
  readonly view: Pick<TurnView, "parts" | "tools" | "older">;
};

export type Shown = { readonly kind: typeof ShownKind.Stored; readonly baseline: StoredBaseline } | { readonly kind: typeof ShownKind.Live };

export const shownLive: Shown = { kind: ShownKind.Live };

export const shownFrom = (baseline: StoredBaseline | undefined): Shown => (baseline === undefined || baseline.view.parts.length === 0 ? shownLive : { kind: ShownKind.Stored, baseline });

const RANK = { pending: 0, awaiting_approval: 1, running: 2, succeeded: 3, failed: 3, denied: 3 } as const satisfies Record<ToolStatus, number>;

/** The kinds both views build one for one from the same messages. */
const COUNTED = ["text", "reasoning", "user"] as const;

const countOf = (parts: TurnView["parts"], kind: (typeof COUNTED)[number]): number => parts.filter((part) => part.kind === kind).length;

/** By tool use id: a stored call read before its row was written has no other id. */
const toolsByUse = (tools: TurnView["tools"]) => new Map(Object.values(tools).map((tool) => [tool.toolUseId, tool]));

/** A partial stored turn's counts are a floor a half-done replay can pass, so its newest text must be in the replay too. */
function holdsNewest(parts: TurnView["parts"], view: StoredBaseline["view"]): boolean {
  if (view.older === undefined) return true;
  const last = view.parts.findLast((part) => part.kind === "text");
  return last === undefined || parts.some((part) => part.kind === "text" && part.text === last.text);
}

/** True when drawing the replay instead of the stored turn takes nothing away. */
function covers(live: LiveTurn, { cursor, view }: StoredBaseline): boolean {
  const replayed = toolsByUse(live.tools);
  return (
    live.lastSeq >= cursor &&
    holdsNewest(live.parts, view) &&
    COUNTED.every((kind) => countOf(live.parts, kind) >= countOf(view.parts, kind)) &&
    Object.values(view.tools).every((tool) => {
      const now = replayed.get(tool.toolUseId);
      return now !== undefined && RANK[now.status] >= RANK[tool.status];
    })
  );
}

/** A request the stored turn does not show must reach the person, whatever else differs. */
function asksAnew(live: LiveTurn, { cursor, view }: StoredBaseline): boolean {
  const stored = toolsByUse(view.tools);
  // A call the stored turn shows as further along is an old request in the replay, not a new one.
  return live.lastSeq > cursor && Object.values(live.tools).some((tool) => tool.status === "awaiting_approval" && (stored.get(tool.toolUseId)?.status ?? "pending") === "pending");
}

export function shownAfter(shown: Shown, live: LiveTurn): Shown {
  if (shown.kind === ShownKind.Live) return shown;
  return live.gap || covers(live, shown.baseline) || asksAnew(live, shown.baseline) ? shownLive : shown;
}
