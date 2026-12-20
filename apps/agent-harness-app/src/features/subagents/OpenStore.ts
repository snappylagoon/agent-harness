import { useSyncExternalStore } from "react";


let open = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (open !== next) {
    open = next;
    listeners.forEach((notify) => notify());
  }
}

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
