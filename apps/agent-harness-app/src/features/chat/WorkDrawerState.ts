import { useSyncExternalStore } from "react";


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
