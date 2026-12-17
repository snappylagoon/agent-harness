import { useSyncExternalStore } from "react";

// The rules behind "Show full message" (docs/APP.md, "Long messages"). One pure reducer, one pure line rule, and a small store that keeps the choice per message
// while the app is open (nothing is saved to disk), so a message that draws again, or scrolls out and back in, keeps its choice.
//
//   state       event      next
//   Collapsed   Expand     Expanded
//   Collapsed   Collapse   Collapsed
//   Expanded    Collapse   Collapsed
//   Expanded    Expand     Expanded
//
// `overflowing` is not state: it is read from the layout each time the box resizes (`overflowsLines`), and the button shows only while it is true.

/** How many lines a message shows before "Show full message". */
export const CLAMP_LINES = 15;

/** The most characters one clamped text draws. Text past it is not drawn and the box says so; a message is never cut in the data. */
export const MAX_EXPANDED_CHARS = 100_000;

export const ClampState = { Collapsed: "collapsed", Expanded: "expanded" } as const;
export type ClampState = (typeof ClampState)[keyof typeof ClampState];

export const ClampEvent = { Expand: "expand", Collapse: "collapse" } as const;
export type ClampEvent = (typeof ClampEvent)[keyof typeof ClampEvent];

export function clampReducer(_state: ClampState, event: ClampEvent): ClampState {
  switch (event) {
    case ClampEvent.Expand:
      return ClampState.Expanded;
    case ClampEvent.Collapse:
      return ClampState.Collapsed;
  }
}

/** Half a pixel of rounding in the layout must not make a box of exactly `maxLines` lines overflow. */
const TOLERANCE_PX = 1;

/** Whether content of `contentHeight` px is taller than `maxLines` lines of `lineHeight` px. An empty box or a box with no line height never overflows. */
export function overflowsLines({ contentHeight, lineHeight, maxLines = CLAMP_LINES }: { readonly contentHeight: number; readonly lineHeight: number; readonly maxLines?: number }): boolean {
  if (!(lineHeight > 0) || !(contentHeight > 0)) return false;
  return contentHeight > lineHeight * maxLines + TOLERANCE_PX;
}

/** The text a clamped box draws, and how many characters it left out. */
export function cappedText(text: string, max: number = MAX_EXPANDED_CHARS): { readonly shown: string; readonly omitted: number } {
  return text.length <= max ? { shown: text, omitted: 0 } : { shown: text.slice(0, max), omitted: text.length - max };
}

const choices = new Map<string, ClampState>();
const watchers = new Set<() => void>();

const watch = (notify: () => void): (() => void) => {
  watchers.add(notify);
  return () => void watchers.delete(notify);
};

export const clampStateOf = (key: string): ClampState => choices.get(key) ?? ClampState.Collapsed;

/** Apply an event to the state of one message. */
export function sendClamp(key: string, event: ClampEvent): void {
  const next = clampReducer(clampStateOf(key), event);
  if (next === clampStateOf(key)) return;
  choices.set(key, next);
  for (const notify of [...watchers]) notify();
}

export const useClampState = (key: string): ClampState => useSyncExternalStore(watch, () => clampStateOf(key), () => ClampState.Collapsed);

/** Forget every choice: for a test that wants a clean store. */
export function resetClamps(): void {
  choices.clear();
  for (const notify of [...watchers]) notify();
}
