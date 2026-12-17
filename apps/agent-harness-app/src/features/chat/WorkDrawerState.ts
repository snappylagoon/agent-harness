import { useSyncExternalStore } from "react";

// The two small stores behind the "Working for" and "Worked for" rows (docs/APP.md, "Working and Worked for"). Nothing here is saved to disk.
//
// Drawer: the person's choice for one turn, kept while the app is open so a card that draws again (or leaves and comes back) keeps its drawer as the person left it.
// A turn with no choice is closed; a turn that was working and ends is therefore closed at once, unless the person had opened it.
//
//   choice     event                 next
//   none       toggle                open
//   open       toggle                closed
//   closed     toggle                open
//
// Clock: ONE timer for every "Working for" row on the screen. It runs only while a row listens, and a row reads the second it is in, so two rows never disagree.

const choices = new Map<string, boolean>();
const watchers = new Set<() => void>();

const watch = (notify: () => void): (() => void) => {
  watchers.add(notify);
  return () => void watchers.delete(notify);
};

/** Whether the drawer of a turn is open. */
export const drawerOpen = (turnId: string): boolean => choices.get(turnId) ?? false;

/** Open or close the drawer of a turn: the person's choice. */
export function setDrawerOpen(turnId: string, open: boolean): void {
  choices.set(turnId, open);
  for (const notify of [...watchers]) notify();
}

export const useDrawerOpen = (turnId: string): boolean => useSyncExternalStore(watch, () => drawerOpen(turnId), () => false);

/** Forget every choice: for a test that wants a clean store. */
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

/** The current time in epoch ms, cut to the second, drawing again each second while the caller is on screen. */
export const useSecondClock = (): number => useSyncExternalStore(watchClock, secondNow, secondNow);
