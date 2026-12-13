import { useSyncExternalStore } from "react";

import type { PaneId } from "./Layout";

// Which pane has the keyboard: one store, read by the keymap, mark-seen and the hash. Every chat pane streams live whether or not it is focused; focus
// only decides keyboard input, mark_seen and the address. No React in the core; `useFocusedPane` is the hook over it.

let focused: PaneId | null = null;
const listeners = new Set<() => void>();

export const getFocusedPane = (): PaneId | null => focused;

export function setFocusedPane(id: PaneId | null): void {
  if (focused !== id) {
    focused = id;
    listeners.forEach((listener) => listener());
  }
}

export function subscribeFocusedPane(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useFocusedPane = (): PaneId | null => useSyncExternalStore(subscribeFocusedPane, getFocusedPane, getFocusedPane);
