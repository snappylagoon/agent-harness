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
export function createVisibleInvalidator(queries: Pick<QueryClient, "invalidateQueries"> & Partial<Pick<QueryClient, "getQueryCache">>, doc: VisibilityDoc | undefined): VisibleInvalidator {
  const held = new Map<string, QueryKey>();
  const hidden = (): boolean => doc?.visibilityState === "hidden";
  const pending = new Set<Promise<unknown>>();
  const run = (key: QueryKey, refetchType: "active" | "none"): void => {
    // Recheck after the initial fetch or an in-flight refresh that we chose to share.
    const branches = (key[0] === "projects" || key[0] === "sessions") && key[1] === "git_branches";
    const share = branches || key[0] === "subagents" || key[0] === "approvals" ||
      (key[0] === "sessions" && (key.length === 1 || key[1] === "turn_changes"));
    if (share || key[0] === "sessions") {
      const initial = queries.getQueryCache?.().findAll({ queryKey: key, fetchStatus: "fetching" }) ?? [];
      for (const query of initial) {
        const read = query.promise;
        if ((!share && query.state.data !== undefined) || !read || pending.has(read)) continue;
        pending.add(read);
        const refresh = () => {
          if (pending.delete(read)) invalidate([query.queryKey]);
        };
        void read.then(refresh, refresh);
      }
    }
    if (share) {
      void queries.invalidateQueries({ queryKey: key, refetchType }, { cancelRefetch: false });
    } else {
      void queries.invalidateQueries({ queryKey: key, refetchType });
    }
  };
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
  return { invalidate, stop: () => { doc?.removeEventListener("visibilitychange", onChange); held.clear(); pending.clear(); } };
}
