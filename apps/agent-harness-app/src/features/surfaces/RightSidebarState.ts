import { useSyncExternalStore } from "react";

import { readPluginState, writePluginState } from "../../lib/PluginState";
import { SIDEBAR_DEFAULT, clampWidth } from "./Geometry";


export const RightSidebarPhase = { Closed: "closed", Open: "open" } as const;
export type RightSidebarPhase = (typeof RightSidebarPhase)[keyof typeof RightSidebarPhase];

export type RightSidebarState =
  | { readonly phase: typeof RightSidebarPhase.Closed; readonly width: number }
  | { readonly phase: typeof RightSidebarPhase.Open; readonly width: number };

export const RightSidebarEventKind = {
  Toggle: "toggle",
  Show: "show",
  Hide: "hide",
  SetWidth: "set_width",
  ResetWidth: "reset_width",
} as const;
export type RightSidebarEventKind = (typeof RightSidebarEventKind)[keyof typeof RightSidebarEventKind];

export type RightSidebarEvent =
  | { readonly kind: typeof RightSidebarEventKind.Toggle | typeof RightSidebarEventKind.Show | typeof RightSidebarEventKind.Hide | typeof RightSidebarEventKind.ResetWidth }
  | { readonly kind: typeof RightSidebarEventKind.SetWidth; readonly width: number };

const closed = (width: number): RightSidebarState => ({ phase: RightSidebarPhase.Closed, width });
const open = (width: number): RightSidebarState => ({ phase: RightSidebarPhase.Open, width });

export function reduceRightSidebar(state: RightSidebarState, event: RightSidebarEvent, viewport: number): RightSidebarState {
  switch (state.phase) {
    case RightSidebarPhase.Closed:
      return event.kind === RightSidebarEventKind.Toggle || event.kind === RightSidebarEventKind.Show ? open(state.width) : state;
    case RightSidebarPhase.Open:
      switch (event.kind) {
        case RightSidebarEventKind.Toggle:
        case RightSidebarEventKind.Hide:
          return closed(state.width);
        case RightSidebarEventKind.SetWidth:
          return open(clampWidth(event.width, viewport));
        case RightSidebarEventKind.ResetWidth:
          return open(clampWidth(SIDEBAR_DEFAULT, viewport));
        default:
          return state;
      }
  }
}

export const GIT_HISTORY_TAB = "builtin:git-history";
export type GitHistoryTarget = { readonly projectId: string; readonly sessionId: string; readonly title: string };
export type RightSidebarSnapshot = {
  readonly state: RightSidebarState;
  readonly tab: string | null;
  readonly available: boolean;
  readonly gitHistory: GitHistoryTarget | null;
};

const OWNER = "app";
const KEY = "sidebar-right";

function load(): RightSidebarSnapshot {
  const raw = readPluginState<unknown>(OWNER, KEY);
  const value = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const width = typeof value["width"] === "number" ? value["width"] : SIDEBAR_DEFAULT;
  const isOpen = typeof value["open"] === "boolean" ? value["open"] : true;
  return { state: isOpen ? open(width) : closed(width), tab: typeof value["tab"] === "string" ? value["tab"] : null, available: false, gitHistory: null };
}

let snapshot: RightSidebarSnapshot | null = null;
const listeners = new Set<() => void>();

export const getRightSidebar = (): RightSidebarSnapshot => (snapshot ??= load());
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function publish(next: RightSidebarSnapshot): void {
  const before = getRightSidebar();
  snapshot = next;
  if (next.state !== before.state || next.tab !== before.tab) {
    writePluginState(OWNER, KEY, { open: next.state.phase !== RightSidebarPhase.Closed, width: next.state.width, tab: next.tab });
  }
  listeners.forEach((listener) => listener());
}

export function dispatchRightSidebar(event: RightSidebarEvent): void {
  const current = getRightSidebar();
  const next = reduceRightSidebar(current.state, event, window.innerWidth);
  if (next !== current.state && (current.available || event.kind !== RightSidebarEventKind.Toggle)) {
    publish({ ...current, state: next });
  }
}

export function setRightSidebarTab(tab: string): void {
  const current = getRightSidebar();
  if (current.tab !== tab) publish({ ...current, tab });
}

export function showGitHistory(target: GitHistoryTarget): void {
  const current = getRightSidebar();
  const state = reduceRightSidebar(current.state, { kind: RightSidebarEventKind.Show }, window.innerWidth);
  publish({ ...current, state, tab: GIT_HISTORY_TAB, gitHistory: target });
}

export function setRightSidebarAvailable(available: boolean): void {
  const current = getRightSidebar();
  if (current.available !== available) publish({ ...current, available });
}

export function resetRightSidebar(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

export const useRightSidebar = (): RightSidebarSnapshot => useSyncExternalStore(subscribe, getRightSidebar, getRightSidebar);

export const isRightSidebarKey = (event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "repeat">): boolean =>
  (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && !event.repeat && typeof event.key === "string" && event.key.toLowerCase() === "b";
