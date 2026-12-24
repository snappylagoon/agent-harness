import type { QueryClient, QueryKey } from "@tanstack/react-query";

export type VisibilityDoc = {
  readonly visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
};

export type VisibleInvalidator = { readonly invalidate: (list: readonly QueryKey[]) => void; readonly stop: () => void };

/**
 * Invalidates the keys of a bus burst. A visible window refetches the active queries now.
 * A hidden window only marks them stale (refetchType none) and refetches the active ones once when it is visible again.
 */
export function createVisibleInvalidator(queries: Pick<QueryClient, "invalidateQueries">, doc: VisibilityDoc | undefined): VisibleInvalidator {
  const held = new Map<string, QueryKey>();
  const hidden = (): boolean => doc?.visibilityState === "hidden";
  const run = (key: QueryKey, refetchType: "active" | "none"): void => void queries.invalidateQueries({ queryKey: key, refetchType });
  const invalidate = (list: readonly QueryKey[]): void => {
    for (const key of list) {
      if (hidden()) {
        held.set(JSON.stringify(key), key);
        run(key, "none");
      } else run(key, "active");
    }
  };
  const onChange = (): void => {
    if (hidden() || held.size === 0) return;
    const list = [...held.values()];
    held.clear();
    for (const key of list) run(key, "active");
  };
  doc?.addEventListener("visibilitychange", onChange);
  return { invalidate, stop: () => { doc?.removeEventListener("visibilitychange", onChange); held.clear(); } };
}
