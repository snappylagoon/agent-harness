import type { PanePlacement } from "@agent-harness/protocol/PanePlacement";
import { createContext, useContext } from "react";

import { PaneKind } from "./Constants";
import { groupsOf } from "./Layout";
import type { LayoutDoc, PaneId } from "./Layout";

// What a pane knows about itself. The default (no pane, focused, writable) is today's single chat, so the flag-off page needs no provider.

export type PaneContextValue = {
  readonly paneId: PaneId | null;
  readonly sessionId: string | null;
  /** The project id of the pane's layout scope, when inside a project layout. */
  readonly projectId?: string | null;
  /** The active chat session id in the same workspace, if any. */
  readonly activeSessionId?: string | null;
  /** What the layout keeps of the pane, given to a plugin that replaces its kind (`api.pane`): the kind, a terminal's id, a browser's address. */
  readonly ref: { readonly kind: PaneKind; readonly terminalId: string | null; readonly url: string | null } | null;
  /** The pane has the keyboard (mark_seen, the hash); it does not decide whether the pane streams. */
  readonly focused: boolean;
  /** Another chat pane of the same session has precedence: this one shows the session but cannot send. */
  readonly readOnly: boolean;
  /** What a plugin pane may do to its own pane (`api.pane`): null outside the dock. */
  readonly actions: { close(): void; setTitle(text: string): void; setUrl(url: string): void; openPlugin(entryId: string, placement: PanePlacement): void } | null;
};

export const DEFAULT_PANE: PaneContextValue = { paneId: null, sessionId: null, ref: null, focused: true, readOnly: false, actions: null };

export const PaneContext = createContext<PaneContextValue>(DEFAULT_PANE);
export const usePane = (): PaneContextValue => useContext(PaneContext);

/** A chat pane is read-only when another chat pane of the same session has precedence: the focused one, else (none of them focused) the first in document order. */
export function paneIsReadOnly(doc: LayoutDoc, paneId: PaneId): boolean {
  const ref = doc.panes[paneId];
  if (ref?.kind !== PaneKind.Chat || ref.sessionId === undefined) {
    return false;
  }
  const same = groupsOf(doc.dock)
    .flatMap((group) => group.tabs)
    .filter((id) => doc.panes[id]?.kind === PaneKind.Chat && doc.panes[id]?.sessionId === ref.sessionId);
  if (same.length < 2) {
    return false;
  }
  const owner = doc.active !== null && same.includes(doc.active) ? doc.active : same[0];
  return owner !== paneId;
}
