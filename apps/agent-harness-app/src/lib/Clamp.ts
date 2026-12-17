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
// `overflowing` and `scrolls` are not state: they are read from the layout each time the box resizes (`overflowsLines`, `overflowsBox`). The button shows only while `overflowing` is true;
// an Expanded box of tool text or an agent block (`expandedScroll`) scrolls inside `EXPANDED_MAX_HEIGHT` while `scrolls` is true.

/** How many lines a message shows before "Show full message". */
export const CLAMP_LINES = 15;

/**
 * The tallest an EXPANDED tool text (request, result) or agent / sub-agent block is: taller content scrolls inside the box (a thin scrollbar and the feather of `FadeScroll`), and "Show less" stays under the box.
 * 32rem is 512px: about 26 lines of tool text (12px, relaxed leading) and about 22 lines of agent text (14px), so an expanded box is clearly taller than the 15 collapsed lines and still
 * leaves room for the chat header and composer in an 800px window. The person's own bubble has no such limit.
 */
export const EXPANDED_MAX_HEIGHT = "32rem";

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

/** Whether content of `contentHeight` px is taller than a scroll box of `boxHeight` px (so the box scrolls). An empty or unmeasured box does not. */
export function overflowsBox({ contentHeight, boxHeight }: { readonly contentHeight: number; readonly boxHeight: number }): boolean {
  if (!(boxHeight > 0) || !(contentHeight > 0)) return false;
  return contentHeight > boxHeight + TOLERANCE_PX;
}

/** Whether a wheel of `deltaY` over a scroll box moves the box itself (it is not at that end), so the chat must not treat it as its own scroll. At the end the wheel chains to the chat. */
export function boxTakesWheel({ deltaY, scrollTop, clientHeight, scrollHeight }: { readonly deltaY: number; readonly scrollTop: number; readonly clientHeight: number; readonly scrollHeight: number }): boolean {
  if (scrollHeight - clientHeight <= TOLERANCE_PX) return false;
  return deltaY < 0 ? scrollTop > TOLERANCE_PX : deltaY > 0 && scrollTop + clientHeight < scrollHeight - TOLERANCE_PX;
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
