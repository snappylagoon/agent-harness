import { useSyncExternalStore } from "react";

import type { RouteDef } from "./Router";

// THE ROUTE REGISTRY. The built-in table (`routes.tsx`) seeds it with owner `app`; a plugin adds routes of its own under `/x/<owner>/...` and under
// nothing else, so no plugin path can ever equal, or shadow, a built-in one. `list()` is the built-ins first and then the plugins', and
// `matchRoute` takes the first fit, so the built-ins are matched first too. One registry per mounted app (`App`), as the slot registry is.

export const PLUGIN_ROUTE_PREFIX = "/x/";

export type RouteRegistry = {
  /** Built-ins in table order, then each plugin's routes. */
  readonly list: () => readonly RouteDef[];
  /** Make `owner`'s routes exactly `routes` (a plugin reload). Returns the reasons for the routes refused: a path that is not `/x/<owner>/...`. */
  readonly replaceOwner: (owner: string, routes: readonly RouteDef[]) => readonly string[];
  readonly subscribe: (listener: () => void) => () => void;
  /** Grows on every change, for `useSyncExternalStore`. */
  readonly version: () => number;
};

export function createRouteRegistry(builtins: readonly RouteDef[]): RouteRegistry {
  const byOwner = new Map<string, readonly RouteDef[]>();
  const listeners = new Set<() => void>();
  let version = 0;
  let cached: readonly RouteDef[] = [...builtins];
  const rebuild = (): void => {
    cached = [...builtins, ...[...byOwner.values()].flat()];
    version += 1;
    listeners.forEach((listener) => listener());
  };
  return {
    list: () => cached,
    replaceOwner: (owner, routes) => {
      const refused: string[] = [];
      const kept = routes.filter((route) => {
        const ok = owner !== "app" && route.path.startsWith(`${PLUGIN_ROUTE_PREFIX}${owner}/`) && !route.path.includes("..");
        if (!ok) {
          refused.push(`route "${route.path}" refused: a plugin route lives under ${PLUGIN_ROUTE_PREFIX}${owner}/ (owner "${owner}")`);
        }
        return ok;
      });
      if (kept.length === 0) {
        byOwner.delete(owner);
      } else {
        byOwner.set(owner, kept.map((route) => ({ ...route, owner })));
      }
      rebuild();
      return refused;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
  };
}

/** The route list of a registry, re-read when it changes. */
export function useRouteList(registry: RouteRegistry): readonly RouteDef[] {
  useSyncExternalStore(registry.subscribe, registry.version);
  return registry.list();
}
