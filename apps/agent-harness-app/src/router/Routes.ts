import { useSyncExternalStore } from "react";

import type { RouteDef } from "./Router";


export const PLUGIN_ROUTE_PREFIX = "/x/";

export type RouteRegistry = {
  readonly list: () => readonly RouteDef[];
  readonly replaceOwner: (owner: string, routes: readonly RouteDef[]) => readonly string[];
  readonly subscribe: (listener: () => void) => () => void;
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

export function useRouteList(registry: RouteRegistry): readonly RouteDef[] {
  useSyncExternalStore(registry.subscribe, registry.version);
  return registry.list();
}
