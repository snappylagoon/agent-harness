import { useCallback, useSyncExternalStore } from "react";

import { openAgentPane } from "../layout/Layout";
import { updateLayout } from "../layout/LayoutStore";
import { flagValue } from "../settings/Flags";
import { dockScope } from "../layout/useDockKeys";
import { CHAT_TAB_ID, activeAfterClose, activeOf, closeTab, fixedTabs, openTab, sessionTab, sessionTabId } from "./Tabs";
import type { Tab } from "./Tabs";

// The opened tabs and the shown tab of each chat, kept in the window's memory until it closes (a chat you come back to has the tabs you left). The
// store is module-level and shared by every component, like the current project's. `openSessionTab` is also what the sidebar's Agents pane calls.

type State = { readonly extra: readonly Tab[]; readonly active: string };

const EMPTY: State = { extra: [], active: CHAT_TAB_ID };
const states = new Map<string, State>();
const listeners = new Set<() => void>();

const read = (rootId: string): State => states.get(rootId) ?? EMPTY;
const write = (rootId: string, next: State): void => {
  states.set(rootId, next);
  for (const listener of listeners) {
    listener();
  }
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Open an agent's session as a tab of `rootId`'s strip and show it. */
export function openSessionTab(rootId: string, sessionId: string, label: string): void {
  const state = read(rootId);
  write(rootId, { extra: openTab(state.extra, sessionTab(sessionId, label)), active: sessionTabId(sessionId) });
}

/** Show the chat tab of `rootId` (the tabs it has stay). */
export function showChatTab(rootId: string): void {
  write(rootId, { ...read(rootId), active: CHAT_TAB_ID });
}

/** Forget every chat's tabs (a test calls it between cases). */
export function resetChatTabs(): void {
  states.clear();
  for (const listener of listeners) {
    listener();
  }
}

/** The strip of a chat: all tabs in order (the fixed ones, then the opened), the shown one, and what changes them. */
export function useChatTabs(rootId: string, title: string) {
  const state = useSyncExternalStore(subscribe, () => read(rootId), () => EMPTY);
  const tabs = [...fixedTabs(rootId, title), ...state.extra];
  const active = activeOf(tabs, state.active);
  const select = useCallback((id: string) => write(rootId, { ...read(rootId), active: id }), [rootId]);
  const open = useCallback((sessionId: string, label: string) => openSessionTab(rootId, sessionId, label), [rootId]);
  const close = useCallback(
    (id: string) => {
      const current = read(rootId);
      const all = [...fixedTabs(rootId, ""), ...current.extra];
      write(rootId, { extra: closeTab(current.extra, id), active: activeAfterClose(all, id, activeOf(all, current.active)) });
    },
    [rootId],
  );
  return { tabs, active, select, open, close };
}

/**
 * Open an agent's session from the sidebar: as a tab of the dock group of its root chat on the dock (a pane of its own when no dock is on screen yet: the address opens it), else as a tab of the chat's
 * strip. Returns the session whose address to open (the agent's own on the dock, where the address follows the focused pane; else the root chat).
 */
export function openAgentSession(rootId: string, sessionId: string, label: string): string {
  if (flagValue("dockEnabled")) {
    const scope = dockScope();
    if (scope !== null) {
      updateLayout(scope, (doc) => openAgentPane(doc, rootId, sessionId, label));
    }
    return sessionId;
  }
  openSessionTab(rootId, sessionId, label);
  return rootId;
}
