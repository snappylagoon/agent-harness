import { useSyncExternalStore } from "react";


export const CLAMP_LINES = 15;

export const EXPANDED_MAX_HEIGHT = "32rem";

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

const TOLERANCE_PX = 1;

export function overflowsLines({ contentHeight, lineHeight, maxLines = CLAMP_LINES }: { readonly contentHeight: number; readonly lineHeight: number; readonly maxLines?: number }): boolean {
  if (!(lineHeight > 0) || !(contentHeight > 0)) return false;
  return contentHeight > lineHeight * maxLines + TOLERANCE_PX;
}

export function overflowsBox({ contentHeight, boxHeight }: { readonly contentHeight: number; readonly boxHeight: number }): boolean {
  if (!(boxHeight > 0) || !(contentHeight > 0)) return false;
  return contentHeight > boxHeight + TOLERANCE_PX;
}

export function boxTakesWheel({ deltaY, scrollTop, clientHeight, scrollHeight }: { readonly deltaY: number; readonly scrollTop: number; readonly clientHeight: number; readonly scrollHeight: number }): boolean {
  if (scrollHeight - clientHeight <= TOLERANCE_PX) return false;
  return deltaY < 0 ? scrollTop > TOLERANCE_PX : deltaY > 0 && scrollTop + clientHeight < scrollHeight - TOLERANCE_PX;
}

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

export function sendClamp(key: string, event: ClampEvent): void {
  const next = clampReducer(clampStateOf(key), event);
  if (next === clampStateOf(key)) return;
  choices.set(key, next);
  for (const notify of [...watchers]) notify();
}

export const useClampState = (key: string): ClampState => useSyncExternalStore(watch, () => clampStateOf(key), () => ClampState.Collapsed);

export function resetClamps(): void {
  choices.clear();
  for (const notify of [...watchers]) notify();
}
