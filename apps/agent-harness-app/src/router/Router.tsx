import type { AnchorHTMLAttributes, ComponentType, ReactNode } from "react";
import { useSyncExternalStore } from "react";


export type RouteParams = Readonly<Record<string, string>>;

export type NavPlace = "start" | "end" | "options";

export type RouteDef = {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly owner?: string;
  readonly element: (params: RouteParams) => ReactNode;
  readonly nav?: { readonly label: string; readonly order: number; readonly icon?: ComponentType<{ className?: string }>; readonly Badge?: ComponentType; readonly sidebar?: boolean; readonly place?: NavPlace };
  readonly parent?: string;
  readonly sidebar?: ComponentType;
  readonly fullBleed?: boolean;
};

export type Match = { readonly route: RouteDef; readonly params: RouteParams };

const segments = (path: string): string[] => path.split("/").filter((segment) => segment !== "");

export function matchRoute(routes: readonly RouteDef[], path: string): Match | null {
  const actual = segments(path.split("?")[0] ?? "");
  for (const route of routes) {
    const pattern = segments(route.path);
    if (pattern.length !== actual.length) {
      continue;
    }
    const params: Record<string, string> = {};
    const fits = pattern.every((part, index) => {
      const value = actual[index]!;
      if (part.startsWith(":")) {
        try { params[part.slice(1)] = decodeURIComponent(value); } catch { return false; }
        return true;
      }
      return part === value;
    });
    if (fits) {
      return { route, params };
    }
  }
  return null;
}

export const pathOfHash = (hash: string): string => {
  const path = hash.startsWith("#") ? hash.slice(1) : hash;
  return path === "" ? "/" : path;
};

export const hashOf = (path: string): string => `#${path}`;

export const pathFor = (pattern: string, params: RouteParams = {}): string =>
  `/${segments(pattern)
    .map((part) => (part.startsWith(":") ? encodeURIComponent(params[part.slice(1)] ?? "") : part))
    .join("/")}`;

const locationListeners = new Set<() => void>();
const subscribe = (notify: () => void): (() => void) => {
  locationListeners.add(notify);
  window.addEventListener("hashchange", notify);
  return () => { locationListeners.delete(notify); window.removeEventListener("hashchange", notify); };
};

export function useHashPath(): string {
  return useSyncExternalStore(
    subscribe,
    () => pathOfHash(window.location.hash),
    () => "/",
  );
}

let placeBefore: string | null = null;

export function rememberPlace(path: string): void {
  placeBefore = path;
}

export const placeBeforeOwnSidebar = (): string | null => placeBefore;

export function forgetPlace(): void {
  placeBefore = null;
}

export type NavigationHandler = (path: string, replace: boolean) => void;
let navigationHandler: NavigationHandler | null = null;
export function installNavigationHandler(handler: NavigationHandler): () => void {
  navigationHandler = handler;
  return () => { if (navigationHandler === handler) navigationHandler = null; };
}
export function commitNavigation(path: string, replace: boolean): void {
  if (pathOfHash(window.location.hash) === path) return;
  window.history[replace ? "replaceState" : "pushState"](null, "", hashOf(path));
  locationListeners.forEach((notify) => notify());
}
export function navigate(path: string, options: { readonly replace?: boolean } = {}): void {
  if (navigationHandler !== null) navigationHandler(path, options.replace === true);
  else commitNavigation(path, options.replace === true);
}

export function Link({ to, children, onClick, ...rest }: { to: string; children?: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  return (
    <a href={hashOf(to)} {...rest} onClick={(event) => {
      onClick?.(event);
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (rest.target !== undefined && rest.target !== "_self") || rest.download !== undefined) return;
      event.preventDefault();
      navigate(to);
    }}>
      {children}
    </a>
  );
}
