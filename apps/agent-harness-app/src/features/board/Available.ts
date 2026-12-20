import { useSyncExternalStore } from "react";

import { usePaneEntries } from "../../slots/Entries";
import { useSlotRegistry } from "../../slots/Slot";
import { UiSlot } from "../../slots/Slots";
import { PaneKind } from "../layout/Constants";

export const TASK_BOARD_UI_ENTRY_ID = "task-board/tasks";

let syncedFromHost = false;
const listeners = new Set<() => void>();

export function markUiContributionsSynced(synced = true): void {
  if (syncedFromHost === synced) return;
  syncedFromHost = synced;
  for (const listener of listeners) {
    listener();
  }
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const getSnapshot = (): boolean => syncedFromHost;

const hasTasksContribution = (entries: readonly { readonly id: string; readonly replaces?: string }[]): boolean =>
  entries.some((entry) => entry.id === TASK_BOARD_UI_ENTRY_ID || entry.replaces === PaneKind.Tasks);

export function useTaskBoardAvailable(): boolean {
  const synced = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const entries = usePaneEntries();
  return !synced || hasTasksContribution(entries);
}

export function isTaskBoardAvailable(registry?: { entries(slot: typeof UiSlot.AppPane, ctx?: Record<string, never>): readonly { readonly id: string; readonly replaces?: string }[] }): boolean {
  if (!syncedFromHost) return true;
  if (registry === undefined) return false;
  return hasTasksContribution(registry.entries(UiSlot.AppPane, {}));
}

export { useSlotRegistry };
