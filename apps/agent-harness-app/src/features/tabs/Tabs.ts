// The tabs of one chat's workspace, as plain data: the two fixed tabs (its Tasks, then the orchestrator's chat) and the tabs a person opened after them
// (an agent's session today; other kinds later). The components only draw it. The rules (order, open, close, which tab is shown after a close) are the
// layout model's (`features/layout/`): a strip is one group of panes, and these functions are adapters from tabs to panes and back.

import { CHAT_PANE, FIXED_PANES, TASKS_PANE, entriesOf, groupLayout, orchestratorLayout } from "../layout/ChatModel";
import type { PaneEntry } from "../layout/ChatModel";
import { PaneKind } from "../layout/Constants";
import { closePane, openPane } from "../layout/Layout";

export const TabKind = { Chat: "chat", Tasks: "tasks", Session: "session" } as const;
export type TabKind = (typeof TabKind)[keyof typeof TabKind];

export type Tab = {
  /** Unique in the strip: `chat`, `tasks`, or `session:<id>`. */
  readonly id: string;
  readonly kind: TabKind;
  /** The session the tab shows: the root chat for Chat and Tasks, the agent's session for Session. */
  readonly sessionId: string;
  readonly label: string;
  /** The fixed tabs cannot be closed. */
  readonly closable: boolean;
};

/** The agent whose chats get the Tasks and Orchestrator tabs; any other chat is a regular chat. */
export const ORCHESTRATOR_AGENT = "orchestrator";

export const CHAT_TAB_ID = CHAT_PANE;
export const TASKS_TAB_ID = TASKS_PANE;

export const sessionTabId = (sessionId: string): string => `${TabKind.Session}:${sessionId}`;

const kindOf = (id: string): TabKind => (id === TASKS_PANE ? TabKind.Tasks : id === CHAT_PANE ? TabKind.Chat : TabKind.Session);
const toTab = ({ id, ref }: PaneEntry): Tab => ({ id, kind: kindOf(id), sessionId: ref.sessionId ?? "", label: ref.title ?? "", closable: !FIXED_PANES.includes(id) });
const toEntry = (tab: Tab): PaneEntry => ({ id: tab.id, ref: { kind: tab.kind === TabKind.Tasks ? PaneKind.Tasks : PaneKind.Chat, title: tab.label, sessionId: tab.sessionId } });
const stripOf = (tabs: readonly Tab[], active: string | null = null) => groupLayout(tabs.map(toEntry), active);

/** The fixed tabs of a root chat, in order; the chat tab shows the title it is given. */
export const fixedTabs = (rootId: string, title: string): Tab[] => entriesOf(orchestratorLayout(rootId, title, [])).map(toTab);

/** An agent's session as a tab. */
export const sessionTab = (sessionId: string, label: string): Tab => ({ id: sessionTabId(sessionId), kind: TabKind.Session, sessionId, label, closable: true });

/** The opened tabs with `tab` added at the end; one already there stays where it is. */
export const openTab = (extra: readonly Tab[], tab: Tab): Tab[] => entriesOf(openPane(stripOf(extra), tab.id, toEntry(tab).ref)).map(toTab);

/** The opened tabs without `id`. */
export const closeTab = (extra: readonly Tab[], id: string): Tab[] => entriesOf(closePane(stripOf(extra), id)).map(toTab);

/** The tab to show after `closed` was closed while `active` was shown: the same one when another was closed, else the one before the closed tab (or the chat). */
export const activeAfterClose = (all: readonly Tab[], closed: string, active: string): string =>
  active !== closed ? active : (closePane(stripOf(all, active), closed).active ?? CHAT_TAB_ID);

/** A tab id that is no longer in the strip falls back to the chat. */
export const activeOf = (all: readonly Tab[], id: string): string => (all.some((one) => one.id === id) ? id : CHAT_TAB_ID);
