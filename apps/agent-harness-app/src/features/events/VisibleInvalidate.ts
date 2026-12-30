import type { QueryClient, QueryKey } from "@tanstack/react-query";

export type VisibilityDoc = {
  readonly visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
};

export type VisibleInvalidator = { readonly invalidate: (list: readonly QueryKey[], exact?: boolean) => void; readonly stop: () => void };

/**
 * Invalidates the keys of a bus burst. A visible window refetches the active queries now.
 * A hidden window only marks them stale (refetchType none) and refetches the active ones once when it is visible again.
 */
export function createVisibleInvalidator(queries: Pick<QueryClient, "invalidateQueries"> & Partial<Pick<QueryClient, "getQueryCache">>, doc: VisibilityDoc | undefined): VisibleInvalidator {
  const held = new Map<string, { readonly key: QueryKey; readonly exact: boolean }>();
  const hidden = (): boolean => doc?.visibilityState === "hidden";
  const pending = new Set<Promise<unknown>>();
  const run = (key: QueryKey, refetchType: "active" | "none", exact: boolean): void => {
    // Recheck after the initial fetch or an in-flight refresh that we chose to share.
    const branches = (key[0] === "projects" || key[0] === "sessions") && key[1] === "git_branches";
    const share = branches || key[0] === "subagents" || key[0] === "approvals" ||
      (key[0] === "sessions" && (key.length === 1 || key[1] === "turn_changes"));
    if (exact || share || key[0] === "sessions") {
      const initial = queries.getQueryCache?.().findAll({ queryKey: key, fetchStatus: "fetching", exact }) ?? [];
      for (const query of initial) {
        const read = query.promise;
        if ((!share && query.state.data !== undefined) || !read || pending.has(read)) continue;
        pending.add(read);
        const refresh = () => {
          if (pending.delete(read)) invalidate([query.queryKey], exact);
        };
        void read.then(refresh, refresh);
      }
    }
    if (share) {
      void queries.invalidateQueries({ queryKey: key, refetchType, exact }, { cancelRefetch: false });
    } else {
      void queries.invalidateQueries({ queryKey: key, refetchType, exact });
    }
  };
  const invalidate = (list: readonly QueryKey[], exact = false): void => {
    for (const key of list) {
      if (hidden()) {
        const id = JSON.stringify(key);
        const previous = held.get(id);
        held.set(id, { key, exact: previous === undefined ? exact : previous.exact && exact });
        run(key, "none", exact);
      } else run(key, "active", exact);
    }
  };
  const onChange = (): void => {
    if (hidden() || held.size === 0) return;
    const list = [...held.values()];
    held.clear();
    for (const { key, exact } of list) run(key, "active", exact);
  };
  doc?.addEventListener("visibilitychange", onChange);
  return { invalidate, stop: () => { doc?.removeEventListener("visibilitychange", onChange); held.clear(); pending.clear(); } };
}
