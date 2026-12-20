import { useSyncExternalStore } from "react";

import { dockScope } from "../layout/useDockKeys";
import { openTurnDiffPane, openChangesPane } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";


export type ChangesTarget = { readonly sessionId: string; readonly turnId: string; readonly nonce: number };

let target: ChangesTarget | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useChangesTarget = (): ChangesTarget | null => useSyncExternalStore(subscribe, () => target, () => target);

export function showTurnChanges(sessionId: string, turnId: string): void {
  const scope = dockScope();
  if (scope !== null) {
    updateLayout(scope, (doc) => openChangesPane(doc, sessionId));
  }
  target = { sessionId, turnId, nonce: (target?.nonce ?? 0) + 1 };
  listeners.forEach((listener) => listener());
}

export function resetChangesTarget(): void {
  target = null;
  listeners.forEach((listener) => listener());
}

export function showTurnFileDiff(sessionId: string, turnId: string, path: string): void {
  const scope = dockScope();
  if (scope !== null) updateLayout(scope, (doc) => openTurnDiffPane(doc, sessionId, turnId, path));
}
