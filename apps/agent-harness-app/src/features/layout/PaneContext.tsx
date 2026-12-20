import type { PanePlacement } from "@agent-harness/protocol/PanePlacement";
import { createContext, useContext } from "react";

import { PaneKind } from "./Constants";
import { groupsOf } from "./Layout";
import type { LayoutDoc, PaneId } from "./Layout";


export type PaneContextValue = {
  readonly paneId: PaneId | null;
  readonly sessionId: string | null;
  readonly projectId?: string | null;
  readonly activeSessionId?: string | null;
  readonly ref: { readonly kind: PaneKind; readonly terminalId: string | null; readonly url: string | null } | null;
  readonly focused: boolean;
  readonly readOnly: boolean;
  readonly actions: { close(): void; setTitle(text: string): void; setUrl(url: string): void; openPlugin(entryId: string, placement: PanePlacement): void } | null;
};

export const DEFAULT_PANE: PaneContextValue = { paneId: null, sessionId: null, ref: null, focused: true, readOnly: false, actions: null };

export const PaneContext = createContext<PaneContextValue>(DEFAULT_PANE);
export const usePane = (): PaneContextValue => useContext(PaneContext);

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
