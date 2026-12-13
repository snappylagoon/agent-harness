import { LayoutScopeKind, PaneKind } from "./Constants";
import { defaultLayout, groupsOf } from "./Layout";
import type { LayoutDoc, PaneId, PaneRef } from "./Layout";

// The chat tab strips as a layout: the read model the strips in `features/tabs/` stand on. An orchestrator chat is one group with its Tasks, its
// chat (the Orchestrator) and the agent sessions opened after them; a regular chat is one group of the open chats. Pane ids are the tab ids.

export const TASKS_PANE = "tasks";
export const CHAT_PANE = "chat";
/** The panes that cannot be closed. */
export const FIXED_PANES: readonly PaneId[] = [TASKS_PANE, CHAT_PANE];

export type PaneEntry = { readonly id: PaneId; readonly ref: PaneRef };

/** One group holding `entries` in order, `active` shown (the first when it is null or not among them). */
export function groupLayout(entries: readonly PaneEntry[], active: PaneId | null = null): LayoutDoc {
  const base = defaultLayout({ kind: LayoutScopeKind.Global, id: "" });
  const tabs = entries.map((entry) => entry.id);
  const shown = active !== null && tabs.includes(active) ? active : (tabs[0] ?? null);
  return { ...base, dock: { type: "group", id: "g1", tabs, active: shown }, panes: Object.fromEntries(entries.map((entry) => [entry.id, entry.ref])), active: shown };
}

/** The panes of the first group, in order. */
export const entriesOf = (doc: LayoutDoc): PaneEntry[] =>
  (groupsOf(doc.dock)[0]?.tabs ?? []).flatMap((id) => {
    const ref = doc.panes[id];
    return ref === undefined ? [] : [{ id, ref }];
  });

/** The layout of an orchestrator chat: Tasks, then the chat titled `title`, then the opened agent panes. */
export const orchestratorLayout = (rootId: string, title: string, opened: readonly PaneEntry[], active: PaneId = CHAT_PANE): LayoutDoc =>
  groupLayout(
    [
      { id: TASKS_PANE, ref: { kind: PaneKind.Tasks, title: "Tasks", sessionId: rootId } },
      { id: CHAT_PANE, ref: { kind: PaneKind.Chat, title, sessionId: rootId } },
      ...opened,
    ],
    active,
  );

/** The layout of a regular chat: the open chats, `current` shown. */
export const regularLayout = (ids: readonly string[], current: string | null = null): LayoutDoc =>
  groupLayout(ids.map((id) => ({ id, ref: { kind: PaneKind.Chat, sessionId: id } })), current);
