import { useSyncExternalStore } from "react";


/** The sessions whose Subagents menu is open: one chat's menu never opens another's. */
const open = new Set<string>();
const listeners = new Set<() => void>();
const changed = (): void => listeners.forEach((notify) => notify());

export function openSubAgentMenu(sessionId: string): void {
  if (open.has(sessionId)) return;
  open.add(sessionId);
  changed();
}

/** Without a session, closes every menu. */
export function closeSubAgentMenu(sessionId?: string): void {
  if (sessionId === undefined ? open.size === 0 : !open.delete(sessionId)) return;
  if (sessionId === undefined) open.clear();
  changed();
}

const subscribe = (notify: () => void): (() => void) => {
  listeners.add(notify);
  return () => listeners.delete(notify);
};

export const useSubAgentMenuOpen = (sessionId: string): boolean =>
  useSyncExternalStore(
    subscribe,
    () => open.has(sessionId),
    () => false,
  );
