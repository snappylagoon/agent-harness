import { useSyncExternalStore } from "react";

/** Whether the rebuild dialog is open: the palette opens it, the dialog closes it. */
let open = false;
const listeners = new Set<() => void>();

export function setRebuildDialogOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  listeners.forEach((listener) => listener());
}

export function useRebuildDialogOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
    () => false,
  );
}
