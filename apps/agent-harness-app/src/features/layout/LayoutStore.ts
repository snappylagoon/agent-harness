import { useCallback, useSyncExternalStore } from "react";

import { pluginStateKeys, readPluginState, writePluginState, writePluginStateConfirmed } from "../../lib/PluginState";
import { LAYOUT_MAX_CHARS, LAYOUT_OWNER, LAYOUT_WRITE_DELAY_MS, layoutKey, LayoutScopeKind, PaneKind } from "./Constants";
import type { LayoutDoc, LayoutScope } from "./Layout";
import { closePane, openPane, parseLayout } from "./Layout";
import { reconcileProjectTasks } from "./ProjectTasks";

// The layout docs in the window's memory, one per scope, saved through the `usePluginState` seam (`lib/PluginState.ts`: the only place that touches
// storage) under `dock.<scope>`, about 500 ms after the last change. A saved doc that is corrupt or of an unknown version gives the default.
// Both dock and fallback presentation consume these same scoped documents.

const docs = new Map<string, LayoutDoc>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

const keyOf = (scope: LayoutScope): string => layoutKey(scope.kind, scope.id);
const notify = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

/** The layout of `scope`: the one in memory, else the saved one, else the default. The same object until it changes. */
export function getLayout(scope: LayoutScope): LayoutDoc {
  const key = keyOf(scope);
  let doc = docs.get(key);
  if (doc === undefined) {
    doc = reconcileProjectTasks(parseLayout(readPluginState<unknown>(LAYOUT_OWNER, key), scope));
    docs.set(key, doc);
  }
  return doc;
}

function save(scope: LayoutScope): void {
  const key = keyOf(scope);
  timers.delete(key);
  const doc = docs.get(key);
  if (doc !== undefined && JSON.stringify(doc).length <= LAYOUT_MAX_CHARS) {
    writePluginState(LAYOUT_OWNER, key, { ...reconcileProjectTasks(doc), active: null });
  }
}

/** Replace the layout of `scope`: history changes save immediately, other changes after a short wait. */
export function setLayout(scope: LayoutScope, doc: LayoutDoc): void {
  const key = keyOf(scope);
  const previous = docs.get(key);
  const setup = doc.projectSetup ?? docs.get(key)?.projectSetup;
  const next = reconcileProjectTasks(setup !== undefined && scope.kind === LayoutScopeKind.Project && doc.projectSetup === undefined ? { ...doc, projectSetup: setup } : doc);
  if (docs.get(key) === next) return;
  docs.set(key, next);
  const pending = timers.get(key);
  if (pending !== undefined) {
    clearTimeout(pending);
  }
  if (previous?.closedTabs !== next.closedTabs) save(scope);
  else timers.set(key, setTimeout(() => save(scope), LAYOUT_WRITE_DELAY_MS));
  notify();
}

/** Change the layout of `scope` with one of the pure actions of `Layout.ts`. */
export const updateLayout = (scope: LayoutScope, change: (doc: LayoutDoc) => LayoutDoc): void => setLayout(scope, change(getLayout(scope)));

/** Write every waiting change now. */
export function flushLayouts(): void {
  for (const [key, timer] of [...timers]) {
    clearTimeout(timer);
    const doc = docs.get(key);
    if (doc !== undefined) {
      save(doc.scope);
    }
  }
}

type FlushTarget = { addEventListener(type: string, listener: () => void): void; removeEventListener(type: string, listener: () => void): void };

/**
 * Write the waiting changes when the window is going away: `pagehide` and `beforeunload` (a reload, a close), and the page turning hidden (the shell hides the
 * window on close, and a hidden window can be ended without another event). A graceful close then keeps the last 500 ms of changes without waiting for the timer.
 * Returns what removes the listeners.
 */
export function installLayoutFlush(win: FlushTarget, doc: FlushTarget & { readonly visibilityState: string }): () => void {
  const onHide = (): void => flushLayouts();
  const onVisibility = (): void => {
    if (doc.visibilityState === "hidden") {
      flushLayouts();
    }
  };
  win.addEventListener("pagehide", onHide);
  win.addEventListener("beforeunload", onHide);
  doc.addEventListener("visibilitychange", onVisibility);
  return () => {
    win.removeEventListener("pagehide", onHide);
    win.removeEventListener("beforeunload", onHide);
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}

/** Forget the layouts in memory, the waiting writes and the remembered last chat (a test calls it between cases; the saved layouts stay). */
export function resetLayouts(): void {
  for (const timer of timers.values()) {
    clearTimeout(timer);
  }
  timers.clear();
  docs.clear();
  notify();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const observeLayouts = subscribe;

/** Repair confirmed legacy ownership only after a durable destination exists; errors keep recoverable refs. */
export async function relocateSessionPanes(sessionId: string, destination: LayoutScope, current: () => boolean): Promise<void> {
  const destinationKey = keyOf(destination);
  const candidates = new Set([...docs.keys(), ...pluginStateKeys(LAYOUT_OWNER, "dock.")]);
  for (const key of candidates) {
    if (!current() || key === destinationKey || (key !== "dock.global" && !key.startsWith("dock.project."))) continue;
    const source: LayoutScope = key === "dock.global" ? { kind: LayoutScopeKind.Global, id: "" } : { kind: LayoutScopeKind.Project, id: key.slice("dock.project.".length) };
    const original = getLayout(source);
    const matches = Object.entries(original.panes).filter(([, ref]) => ref.kind === PaneKind.Chat && ref.sessionId === sessionId);
    if (matches.length === 0) continue;
    let target = getLayout(destination);
    for (const [paneId, ref] of matches) {
      if (!Object.values(target.panes).some((pane) => pane.kind === PaneKind.Chat && pane.sessionId === sessionId)) target = openPane(target, target.panes[paneId] === undefined ? paneId : `${paneId}:migrated`, ref);
    }
    setLayout(destination, target);
    const confirmed = await writePluginStateConfirmed(LAYOUT_OWNER, destinationKey, { ...target, active: null });
    if (!confirmed || !current() || !Object.values(getLayout(destination).panes).some((ref) => ref.kind === PaneKind.Chat && ref.sessionId === sessionId)) continue;
    updateLayout(source, (doc) => matches.reduce((next, [paneId, ref]) => next.panes[paneId] === ref ? closePane(next, paneId) : next, doc));
  }
}

/** Close every chat tab of a session in every layout (the global one and each project's), as the host does when a session is archived: it is no longer a place to work in. */
export function closeSessionPanes(sessionId: string): void {
  const candidates = new Set([...docs.keys(), ...pluginStateKeys(LAYOUT_OWNER, "dock.")]);
  for (const key of candidates) {
    if (key !== "dock.global" && !key.startsWith("dock.project.")) continue;
    const scope: LayoutScope = key === "dock.global" ? { kind: LayoutScopeKind.Global, id: "" } : { kind: LayoutScopeKind.Project, id: key.slice("dock.project.".length) };
    const doc = getLayout(scope);
    const matches = Object.entries(doc.panes).filter(([, ref]) => ref.kind === PaneKind.Chat && ref.sessionId === sessionId);
    const closedTabs = doc.closedTabs?.filter(({ ref }) => ref.sessionId !== sessionId);
    if (matches.length === 0 && closedTabs?.length === doc.closedTabs?.length) continue;
    updateLayout(scope, (current) => ({ ...matches.reduce((next, [paneId]) => closePane(next, paneId), current), ...(closedTabs === undefined ? {} : { closedTabs }) }));
  }
}

/** The layout of `scope` and what changes it. */
export function useLayout(scope: LayoutScope) {
  const kind = scope.kind;
  const id = scope.id;
  const doc = useSyncExternalStore(subscribe, () => getLayout({ kind, id }), () => getLayout({ kind, id }));
  const update = useCallback((change: (current: LayoutDoc) => LayoutDoc) => updateLayout({ kind, id }, change), [kind, id]);
  return { doc, update };
}
