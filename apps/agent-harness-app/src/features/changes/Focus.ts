import { useSyncExternalStore } from "react";

import { dockScope } from "../layout/useDockKeys";
import { openTurnDiffPane, openChangesPane } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";

// "Show this turn in the Changes pane" (the chip of a turn card): the dock opens or focuses its Changes pane on the session, and the pane is asked to scroll to the turn.
// `nonce` grows on every ask, so the same turn asked twice scrolls twice.

export type ChangesTarget = { readonly sessionId: string; readonly turnId: string; readonly nonce: number };

let target: ChangesTarget | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useChangesTarget = (): ChangesTarget | null => useSyncExternalStore(subscribe, () => target, () => target);

/** Open (or focus) the Changes pane on `sessionId` and ask it to show `turnId`. Without a dock on screen only the ask is kept. */
export function showTurnChanges(sessionId: string, turnId: string): void {
  const scope = dockScope();
  if (scope !== null) {
    updateLayout(scope, (doc) => openChangesPane(doc, sessionId));
  }
  target = { sessionId, turnId, nonce: (target?.nonce ?? 0) + 1 };
  listeners.forEach((listener) => listener());
}

/** Forget the ask (the tests). */
export function resetChangesTarget(): void {
  target = null;
  listeners.forEach((listener) => listener());
}

/** Review one snapshot file in a normal, restorable dock tab. */
export function showTurnFileDiff(sessionId: string, turnId: string, path: string): void {
  const scope = dockScope();
  if (scope !== null) updateLayout(scope, (doc) => openTurnDiffPane(doc, sessionId, turnId, path));
}
