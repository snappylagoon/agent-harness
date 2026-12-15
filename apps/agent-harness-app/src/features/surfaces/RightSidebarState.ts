import { useSyncExternalStore } from "react";

import { readPluginState, writePluginState } from "../../lib/PluginState";
import { SIDEBAR_DEFAULT, clampWidth } from "./Geometry";

// The right column's one state: closed, open or being resized. The reducer is pure (a table test needs no DOM); the store below keeps the state, the active tab
// and whether a column exists at all, shares them with every toggle (the column's own header and the main area's) and saves them through the plugin state
// (`app` / `sidebar-right`, the same seam as every other window preference).
//
//   state     event                      next
//   closed    Toggle, Show               open
//   open      Toggle, Hide               closed
//   open      DragStart                  resizing (live = width)
//   open      SetWidth, ResetWidth       open (new width)
//   resizing  DragMove                   resizing (live = clamped)
//   resizing  DragEnd                    open (width = live)
//   resizing  DragCancel                 open (width kept)
//   resizing  Toggle, Hide               closed (width kept, the drag is dropped)
//   any other pair is a stale event and changes nothing.

export const RightSidebarPhase = { Closed: "closed", Open: "open", Resizing: "resizing" } as const;
export type RightSidebarPhase = (typeof RightSidebarPhase)[keyof typeof RightSidebarPhase];

export type RightSidebarState =
  | { readonly phase: typeof RightSidebarPhase.Closed; readonly width: number }
  | { readonly phase: typeof RightSidebarPhase.Open; readonly width: number }
  | { readonly phase: typeof RightSidebarPhase.Resizing; readonly width: number; readonly live: number };

export const RightSidebarEventKind = {
  Toggle: "toggle",
  Show: "show",
  Hide: "hide",
  DragStart: "drag_start",
  DragMove: "drag_move",
  DragEnd: "drag_end",
  DragCancel: "drag_cancel",
  SetWidth: "set_width",
  ResetWidth: "reset_width",
} as const;
export type RightSidebarEventKind = (typeof RightSidebarEventKind)[keyof typeof RightSidebarEventKind];

export type RightSidebarEvent =
  | { readonly kind: typeof RightSidebarEventKind.Toggle | typeof RightSidebarEventKind.Show | typeof RightSidebarEventKind.Hide | typeof RightSidebarEventKind.DragStart | typeof RightSidebarEventKind.DragEnd | typeof RightSidebarEventKind.DragCancel | typeof RightSidebarEventKind.ResetWidth }
  | { readonly kind: typeof RightSidebarEventKind.DragMove | typeof RightSidebarEventKind.SetWidth; readonly width: number };

const closed = (width: number): RightSidebarState => ({ phase: RightSidebarPhase.Closed, width });
const open = (width: number): RightSidebarState => ({ phase: RightSidebarPhase.Open, width });

/** The next state for an event. `viewport` is the window's width: the column never takes more than 60% of it. */
export function reduceRightSidebar(state: RightSidebarState, event: RightSidebarEvent, viewport: number): RightSidebarState {
  switch (state.phase) {
    case RightSidebarPhase.Closed:
      return event.kind === RightSidebarEventKind.Toggle || event.kind === RightSidebarEventKind.Show ? open(state.width) : state;
    case RightSidebarPhase.Open:
      switch (event.kind) {
        case RightSidebarEventKind.Toggle:
        case RightSidebarEventKind.Hide:
          return closed(state.width);
        case RightSidebarEventKind.DragStart:
          return { phase: RightSidebarPhase.Resizing, width: state.width, live: state.width };
        case RightSidebarEventKind.SetWidth:
          return open(clampWidth(event.width, viewport));
        case RightSidebarEventKind.ResetWidth:
          return open(clampWidth(SIDEBAR_DEFAULT, viewport));
        default:
          return state;
      }
    case RightSidebarPhase.Resizing:
      switch (event.kind) {
        case RightSidebarEventKind.DragMove:
          return { ...state, live: clampWidth(event.width, viewport) };
        case RightSidebarEventKind.DragEnd:
          return open(state.live);
        case RightSidebarEventKind.DragCancel:
          return open(state.width);
        case RightSidebarEventKind.Toggle:
        case RightSidebarEventKind.Hide:
          return closed(state.width);
        default:
          return state;
      }
  }
}

/** The width to draw: the live one while dragging, else the kept one. */
export const shownWidth = (state: RightSidebarState): number => (state.phase === RightSidebarPhase.Resizing ? state.live : state.width);

export type RightSidebarSnapshot = { readonly state: RightSidebarState; readonly tab: string | null; readonly available: boolean };

const OWNER = "app";
const KEY = "sidebar-right";

/** What was saved, read defensively: anything that is not the expected shape falls back to the default for that field. A resize in progress is never saved. */
function load(): RightSidebarSnapshot {
  const raw = readPluginState<unknown>(OWNER, KEY);
  const value = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const width = typeof value["width"] === "number" ? value["width"] : SIDEBAR_DEFAULT;
  const isOpen = typeof value["open"] === "boolean" ? value["open"] : true;
  return { state: isOpen ? open(width) : closed(width), tab: typeof value["tab"] === "string" ? value["tab"] : null, available: false };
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
  if (next.state.phase !== RightSidebarPhase.Resizing && (next.state !== before.state || next.tab !== before.tab)) {
    writePluginState(OWNER, KEY, { open: next.state.phase !== RightSidebarPhase.Closed, width: next.state.width, tab: next.tab });
  }
  listeners.forEach((listener) => listener());
}

/** Send an event to the column's state (a command from a toggle, the shortcut, the handle). A toggle while there is no column does nothing. */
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

/** Whether a column exists on this screen (set by the column itself): the toggles show only then. */
export function setRightSidebarAvailable(available: boolean): void {
  const current = getRightSidebar();
  if (current.available !== available) publish({ ...current, available });
}

/** Forget the held state so the next read loads what is saved (a test calls it with `resetPluginState`). */
export function resetRightSidebar(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

export const useRightSidebar = (): RightSidebarSnapshot => useSyncExternalStore(subscribe, getRightSidebar, getRightSidebar);

/** The shortcut: Ctrl+Shift+B (Cmd+Shift+B on macOS), the left sidebar's Ctrl+B with Shift. Like the left one it works from any focus; Alt makes it another chord. */
export const isRightSidebarKey = (event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "repeat">): boolean =>
  (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && !event.repeat && typeof event.key === "string" && event.key.toLowerCase() === "b";
