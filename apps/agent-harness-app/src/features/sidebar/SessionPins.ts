import { useMemo, useSyncExternalStore } from "react";

import { useWhoami } from "./Whoami";

const listeners = new Set<() => void>();
const fallback = new Map<string, string>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}

function read(key: string): string | null {
  try {
    return fallback.get(key) ?? window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function decode(value: string | null): Set<string> {
  try {
    const ids: unknown = JSON.parse(value ?? "[]");
    if (Array.isArray(ids)) return new Set(ids.filter((id) => typeof id === "string"));
  } catch {
    // Ignore a damaged preference.
  }
  return new Set();
}

export function movePinnedSession(ids: ReadonlySet<string>, source: string, target: string, edge: "before" | "after"): ReadonlySet<string> {
  if (source === target || !ids.has(source) || !ids.has(target)) return ids;
  const order = [...ids];
  const from = order.indexOf(source);
  order.splice(from, 1);
  const to = order.indexOf(target) + (edge === "after" ? 1 : 0);
  if (from === to) return ids;
  order.splice(to, 0, source);
  return new Set(order);
}

export function useSessionPins(projectId: string | null) {
  const userId = useWhoami();
  const key = "agent-harness-app.session-pins." + JSON.stringify([userId, projectId]);
  const value = useSyncExternalStore(subscribe, () => read(key));
  const pinned = useMemo(() => decode(value), [value]);

  function setPinned(id: string, pin: boolean) {
    if (userId === null) return;
    const ids = decode(read(key));
    if (ids.has(id) === pin) return;
    if (pin) ids.add(id);
    else ids.delete(id);
    save(ids);
  }

  function movePin(source: string, target: string, edge: "before" | "after") {
    if (userId === null) return;
    const ids = decode(read(key));
    const moved = movePinnedSession(ids, source, target, edge);
    if (moved !== ids) save(moved);
  }

  function save(ids: ReadonlySet<string>) {
    const next = JSON.stringify([...ids]);
    try {
      window.localStorage.setItem(key, next);
      fallback.delete(key);
    } catch {
      fallback.set(key, next);
    }
    listeners.forEach((notify) => notify());
  }

  return { pinned, setPinned, movePin, isPinned: (id: string) => userId === null ? undefined : pinned.has(id) };
}
