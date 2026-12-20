import { useSyncExternalStore } from "react";

import type { PaneId } from "./Layout";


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
