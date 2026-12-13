import { useSyncExternalStore } from "react";

import { readPluginState, writePluginState } from "../../lib/PluginState";
import { LAYOUT_OWNER, savedLayoutsKey } from "./Constants";
import type { LayoutScope } from "./Layout";
import { applyShape, parseSaved, savedNamed, shapeOf, storedSaved, withSaved, withoutSaved } from "./SavedLayouts";
import type { SaveResult, SavedLayout } from "./SavedLayouts";
import type { LayoutDoc } from "./Layout";

// The saved layouts of a scope in the window's memory, kept through the `usePluginState` seam (`lib/PluginState.ts`) under `dock.saved.<scope>`, like the layout doc itself. Each change is
// written at once (a person saved it on purpose: no wait). A stored value that is corrupt gives the valid part of it, or none.

const lists = new Map<string, readonly SavedLayout[]>();
const listeners = new Set<() => void>();

const keyOf = (scope: LayoutScope): string => savedLayoutsKey(scope.kind, scope.id);
const NONE: readonly SavedLayout[] = [];

/** The saved layouts of `scope`: the same array until they change. */
export function getSavedLayouts(scope: LayoutScope): readonly SavedLayout[] {
  const key = keyOf(scope);
  let list = lists.get(key);
  if (list === undefined) {
    list = parseSaved(readPluginState<unknown>(LAYOUT_OWNER, key));
    lists.set(key, list);
  }
  return list;
}

function put(scope: LayoutScope, list: readonly SavedLayout[]): void {
  lists.set(keyOf(scope), list);
  writePluginState(LAYOUT_OWNER, keyOf(scope), storedSaved(list));
  listeners.forEach((listener) => listener());
}

/** Save the shape of `doc` as `name` in `scope` (replacing a layout of that name). Returns the result: `ok: false` says why nothing was saved. */
export function saveLayoutAs(scope: LayoutScope, name: string, doc: LayoutDoc): SaveResult {
  const result = withSaved(getSavedLayouts(scope), name, shapeOf(doc));
  if (result.ok) {
    put(scope, result.list);
  }
  return result;
}

export function deleteSavedLayout(scope: LayoutScope, name: string): void {
  const next = withoutSaved(getSavedLayouts(scope), name);
  if (next.length !== getSavedLayouts(scope).length) {
    put(scope, next);
  }
}

/** The doc laid out as the saved layout `name` of `scope` (the same doc when there is none of that name, or it changes nothing). */
export const applySavedLayout = (scope: LayoutScope, name: string, doc: LayoutDoc): LayoutDoc => {
  const saved = savedNamed(getSavedLayouts(scope), name);
  return saved === undefined ? doc : applyShape(doc, saved.shape);
};

/** Forget the lists in memory (a test calls it between cases; the stored ones stay unless the state was cleared too). */
export function resetSavedLayouts(): void {
  lists.clear();
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The saved layouts of `scope` (none when there is no dock on screen), and they render again when one is saved or deleted. */
export function useSavedLayouts(scope: LayoutScope | null): readonly SavedLayout[] {
  const kind = scope?.kind;
  const id = scope?.id;
  return useSyncExternalStore(
    subscribe,
    () => (kind === undefined || id === undefined ? NONE : getSavedLayouts({ kind, id })),
    () => NONE,
  );
}
