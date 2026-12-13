import { useSyncExternalStore } from "react";

// Whether the sub-agent menu (the chip's popover) is open, held outside the component so a command can open it: `/delegates` runs
// `openSubAgentMenu()` through the command client action `open_delegates`. With no sub-agents the chip is not shown, and it closes the
// store again, so a later first sub-agent does not appear with the menu already open.

let open = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (open !== next) {
    open = next;
    listeners.forEach((notify) => notify());
  }
}

/**
 * Open the sub-agent menu of the session on screen. The one function the `open_delegates` client action calls. It does nothing visible
 * while the session has no sub-agents (the chip is not there).
 */
export function openSubAgentMenu(): void {
  set(true);
}

export function closeSubAgentMenu(): void {
  set(false);
}

const subscribe = (notify: () => void): (() => void) => {
  listeners.add(notify);
  return () => listeners.delete(notify);
};

export const useSubAgentMenuOpen = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => open,
    () => false,
  );
