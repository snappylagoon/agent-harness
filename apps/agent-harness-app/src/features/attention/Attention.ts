
export const ATTENTION_TEXT = {
  needsYou: "Needs you",
  working: "Working",
  doneUnseen: "Done, unseen",
  jumpToNextBlocked: "Jump to next blocked",
  manyAgents: (count: number): string => `${count} agents need you`,
  titleCount: (count: number, base: string): string => `(${count}) ${base}`,
} as const;

export const AttentionState = { NeedsYou: "needs_you", Working: "working", DoneUnseen: "done_unseen" } as const;
export type AttentionState = (typeof AttentionState)[keyof typeof AttentionState];

export type Ask = { readonly sessionId: string; readonly askId: string; readonly title?: string };

export type Attention = {
  readonly order: readonly string[];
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

export const windowTitle = (base: string, count: number): string => (count > 0 ? ATTENTION_TEXT.titleCount(count, base) : base);

export const markSeenAllowed = (state: { readonly paneFocused: boolean; readonly windowFocused: boolean; readonly visible: boolean }): boolean => state.paneFocused && state.windowFocused && state.visible;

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


export const shouldNotice = (state: { readonly windowFocused: boolean; readonly sessionIsFocusedPane: boolean }): boolean => !state.windowFocused || !state.sessionIsFocusedPane;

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
