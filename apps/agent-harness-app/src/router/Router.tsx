import type { AnchorHTMLAttributes, ComponentType, ReactNode } from "react";
import { useSyncExternalStore } from "react";

// A hash router in a few lines: the app is a local page (Tauri's asset protocol, a dev server, a file), where `#/sessions/abc` needs
// no server rewrite rule and no dependency. Routes are plain data (`RouteDef`); `routes.tsx` is the table.

export type RouteParams = Readonly<Record<string, string>>;

/** Where a route's entry sits in the sidebar's bottom row: an icon button at the start (the default), an icon button at the end, or an item of the Options menu. */
export type NavPlace = "start" | "end" | "options";

export type RouteDef = {
  /** Stable id, also the React key of the nav entry. */
  readonly id: string;
  /** `/sessions/:id`: a `:name` segment captures one path segment. */
  readonly path: string;
  readonly title: string;
  /** The plugin that contributed the route (stamped by the route registry); a built-in has none. */
  readonly owner?: string;
  readonly element: (params: RouteParams) => ReactNode;
  /**
   * Give it an entry: an icon button in the sidebar's bottom row, or an item of its Options menu (`place`; label as its tooltip and aria-label) and a place in the command palette.
   * Routes with a `:param` have none. `icon` is a lucide icon. `Badge` is drawn on the icon (a count, a dot). `sidebar: false` keeps the
   * route in the palette only (the sessions list is the sidebar's own entry for sessions).
   */
  readonly nav?: { readonly label: string; readonly order: number; readonly icon?: ComponentType<{ className?: string }>; readonly Badge?: ComponentType; readonly sidebar?: boolean; readonly place?: NavPlace };
  /** The id of the route whose sidebar entry stays highlighted while this one is open (a detail page names its list). */
  readonly parent?: string;
  /** A sidebar of its own, drawn in place of the session sidebar while this route is open (Settings: back to the sessions and its options). */
  readonly sidebar?: ComponentType;
  /** The screen fills the area beside the sidebar (no padding, no scroll of its own here): it lays out its own header, scroller and footer. */
  readonly fullBleed?: boolean;
};

export type Match = { readonly route: RouteDef; readonly params: RouteParams };

const segments = (path: string): string[] => path.split("/").filter((segment) => segment !== "");

/** The first route (in table order) whose pattern fits `path`, with its captured params. */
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

/** The path in a location hash: `#/sessions/abc` is `/sessions/abc`; empty is `/`. */
export const pathOfHash = (hash: string): string => {
  const path = hash.startsWith("#") ? hash.slice(1) : hash;
  return path === "" ? "/" : path;
};

/** The hash of a path, with each param segment encoded. */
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

/** The shell notes each path that is drawn with the shared sidebar, so a screen with a sidebar of its own (the settings) can send the person back to it. */
export function rememberPlace(path: string): void {
  placeBefore = path;
}

/** Where the person was before a screen with its own sidebar (the settings): the session they had open, with its address; null when they came straight to it. */
export const placeBeforeOwnSidebar = (): string | null => placeBefore;

/** The shell leaving the page: nothing is remembered for the next one. */
export function forgetPlace(): void {
  placeBefore = null;
}

export type NavigationHandler = (path: string, replace: boolean) => void;
let navigationHandler: NavigationHandler | null = null;
export function installNavigationHandler(handler: NavigationHandler): () => void {
  navigationHandler = handler;
  return () => { if (navigationHandler === handler) navigationHandler = null; };
}
/** The owner alone commits addresses. History API updates notify our external store explicitly. */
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
