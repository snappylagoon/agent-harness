import { useSyncExternalStore } from "react";

import { readPluginState, writePluginState } from "../../lib/PluginState";
import { LAYOUT_OWNER, savedLayoutsKey } from "./Constants";
import type { LayoutScope } from "./Layout";
import { applyShape, parseSaved, savedNamed, shapeOf, storedSaved, withSaved, withoutSaved } from "./SavedLayouts";
import type { SaveResult, SavedLayout } from "./SavedLayouts";
import type { LayoutDoc } from "./Layout";


const lists = new Map<string, readonly SavedLayout[]>();
const listeners = new Set<() => void>();

const keyOf = (scope: LayoutScope): string => savedLayoutsKey(scope.kind, scope.id);
const NONE: readonly SavedLayout[] = [];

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

export const applySavedLayout = (scope: LayoutScope, name: string, doc: LayoutDoc): LayoutDoc => {
  const saved = savedNamed(getSavedLayouts(scope), name);
  return saved === undefined ? doc : applyShape(doc, saved.shape);
};

export function resetSavedLayouts(): void {
  lists.clear();
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useSavedLayouts(scope: LayoutScope | null): readonly SavedLayout[] {
  const kind = scope?.kind;
  const id = scope?.id;
  return useSyncExternalStore(
    subscribe,
    () => (kind === undefined || id === undefined ? NONE : getSavedLayouts({ kind, id })),
    () => NONE,
  );
}
