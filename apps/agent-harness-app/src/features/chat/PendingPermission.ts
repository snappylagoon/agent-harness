import { useSyncExternalStore } from "react";

import type { PermissionChoice } from "./PermissionMode";

/**
 * The mode picked for the session about to be made, from the message box of the new-session screen.
 * It belongs to that one session: it is not remembered between sessions, so a new session starts in the mode its type sets.
 */
let pending: PermissionChoice | null = null;
const watchers = new Set<() => void>();

const watch = (notify: () => void): (() => void) => {
  watchers.add(notify);
  return () => void watchers.delete(notify);
};

export const pendingPermission = (): PermissionChoice | null => pending;

export function setPendingPermission(choice: PermissionChoice | null): void {
  if (pending === choice) return;
  pending = choice;
  for (const notify of [...watchers]) notify();
}

export const usePendingPermission = (): PermissionChoice | null => useSyncExternalStore(watch, pendingPermission, () => null);
