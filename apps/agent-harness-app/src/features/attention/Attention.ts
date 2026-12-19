// The attention rules of the dock as plain data (no React): which sessions wait on a person, in which order, the count, the next one to jump to,
// the window title, when a session may be marked seen, and the rules of the OS notice (the notification subtask uses `shouldNotice` and `coalesceNotice`).

export const ATTENTION_TEXT = {
  needsYou: "Needs you",
  working: "Working",
  status: "Session status",
  doneUnseen: "Done, unseen",
  jumpToNextBlocked: "Jump to next blocked",
  manyAgents: (count: number): string => `${count} agents need you`,
  titleCount: (count: number, base: string): string => `(${count}) ${base}`,
} as const;

export const AttentionState = { NeedsYou: "needs_you", Working: "working", DoneUnseen: "done_unseen" } as const;
export type AttentionState = (typeof AttentionState)[keyof typeof AttentionState];

/** The part of a waiting ask this module reads. */
export type Ask = { readonly sessionId: string; readonly askId: string; readonly title?: string };

export type Attention = {
  /** The sessions that wait, the one with the oldest ask first (the order `approvals.waiting` gives). */
  readonly order: readonly string[];
  /** Per session: how many asks wait and the oldest one. */
  readonly bySession: ReadonlyMap<string, { readonly asks: number; readonly firstAskId: string }>;
  readonly count: number;
};

export function attentionOf(items: readonly Ask[]): Attention {
  const bySession = new Map<string, { asks: number; firstAskId: string }>();
  for (const item of items) {
    const seen = bySession.get(item.sessionId);
    if (seen === undefined) {
      bySession.set(item.sessionId, { asks: 1, firstAskId: item.askId });
    } else {
      seen.asks += 1;
    }
  }
  return { order: [...bySession.keys()], bySession, count: bySession.size };
}

export const blockedCount = (items: readonly Ask[]): number => attentionOf(items).count;

/** The next blocked session after the focused one, wrapping; the focused one only when it is the only one; null when none waits. */
export function nextBlocked(order: readonly string[], focusedSessionId: string | null): string | null {
  if (order.length === 0) {
    return null;
  }
  const at = focusedSessionId === null ? -1 : order.indexOf(focusedSessionId);
  if (at < 0) {
    return order[0]!;
  }
  return order[(at + 1) % order.length]!;
}

/** The window title: `(N) base` when N sessions wait (the demo suffix of `base` is kept), else `base`. */
export const windowTitle = (base: string, count: number): string => (count > 0 ? ATTENTION_TEXT.titleCount(count, base) : base);

/** A session is marked seen only while its pane has focus, the window has focus and the window is visible. */
export const markSeenAllowed = (state: { readonly paneFocused: boolean; readonly windowFocused: boolean; readonly visible: boolean }): boolean => state.paneFocused && state.windowFocused && state.visible;

/** The dot of a row: needs you wins over working, which wins over done-unseen; null when none applies. */
export function stateOf(flags: { readonly blocked: boolean; readonly working?: boolean; readonly doneUnseen?: boolean }): AttentionState | null {
  if (flags.blocked) {
    return AttentionState.NeedsYou;
  }
  if (flags.working === true) {
    return AttentionState.Working;
  }
  return flags.doneUnseen === true ? AttentionState.DoneUnseen : null;
}

export const LABEL_OF: Readonly<Record<AttentionState, string>> = {
  [AttentionState.NeedsYou]: ATTENTION_TEXT.needsYou,
  [AttentionState.Working]: ATTENTION_TEXT.working,
  [AttentionState.DoneUnseen]: ATTENTION_TEXT.doneUnseen,
};

// ---- the OS notice

/** An OS notice is worth showing when the window is not focused or the asking session is not the focused pane. */
export const shouldNotice = (state: { readonly windowFocused: boolean; readonly sessionIsFocusedPane: boolean }): boolean => !state.windowFocused || !state.sessionIsFocusedPane;

/** The asks not noticed yet (an ask id is noticed once ever) and one title for them: the ask's text for one, `N agents need you` for more; null title for none. */
export function coalesceNotice(newAsks: readonly Ask[], alreadyNoticed: ReadonlySet<string>): { readonly fresh: readonly string[]; readonly title: string | null } {
  const seen = new Set(alreadyNoticed);
  const fresh: Ask[] = [];
  for (const ask of newAsks) {
    if (!seen.has(ask.askId)) {
      seen.add(ask.askId);
      fresh.push(ask);
    }
  }
  const title = fresh.length === 0 ? null : fresh.length === 1 ? (fresh[0]!.title ?? ATTENTION_TEXT.needsYou) : ATTENTION_TEXT.manyAgents(fresh.length);
  return { fresh: fresh.map((ask) => ask.askId), title };
}
