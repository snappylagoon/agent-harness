import { useMemo, useSyncExternalStore } from "react";


const choices = new Map<string, boolean>();
const watchers = new Set<() => void>();

const watch = (notify: () => void): (() => void) => {
  watchers.add(notify);
  return () => void watchers.delete(notify);
};

export const drawerOpen = (drawerId: string): boolean => choices.get(drawerId) ?? false;

export function setDrawerOpen(drawerId: string, open: boolean): void {
  choices.set(drawerId, open);
  for (const notify of [...watchers]) notify();
}

/** The part indexes of the open work drawers of a turn, as one stable string such as `0,5` (a drawer id is `<turn id>:<part index>`). */
const openGroups = (turnId: string): string => {
  const prefix = `${turnId}:`;
  const at: number[] = [];
  for (const [drawerId, open] of choices) if (open && drawerId.startsWith(prefix)) at.push(Number(drawerId.slice(prefix.length)));
  return at.sort((a, b) => a - b).join(",");
};

/** Which work drawers of this turn are open: the part index where each starts. */
export function useOpenGroups(turnId: string): ReadonlySet<number> {
  const key = useSyncExternalStore(watch, () => openGroups(turnId), () => "");
  return useMemo(() => new Set(key === "" ? [] : key.split(",").map(Number)), [key]);
}

export const useDrawerOpen = (drawerId: string): boolean => useSyncExternalStore(watch, () => drawerOpen(drawerId), () => false);

export function resetDrawers(): void {
  choices.clear();
  for (const notify of [...watchers]) notify();
}

const clockWatchers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

const secondNow = (): number => Math.floor(Date.now() / 1000) * 1000;

function watchClock(notify: () => void): () => void {
  clockWatchers.add(notify);
  timer ??= setInterval(() => {
    for (const tick of [...clockWatchers]) tick();
  }, 1000);
  return () => {
    clockWatchers.delete(notify);
    if (clockWatchers.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export const useSecondClock = (): number => useSyncExternalStore(watchClock, secondNow, secondNow);
