import { useMemo } from "react";

import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { useWaiting } from "../approvals/Approvals";
import { getFocusedPane } from "../layout/FocusedPane";
import { focusPane } from "../layout/Layout";
import type { LayoutScope } from "../layout/Layout";
import { getLayout, updateLayout } from "../layout/LayoutStore";
import { attentionOf, nextBlocked } from "./Attention";
import type { Ask } from "./Attention";

// The waiting asks of every session and project (`approvals.waiting` is not scoped), as the count, the ordered sessions and the jump to the next one.
// `PaneHost` registers the scope of the dock on screen (`setJumpScope`), so a jump focuses the pane that shows the session; else the address opens it.

let scope: LayoutScope | null = null;
let latest: readonly Ask[] = [];

export function setJumpScope(next: LayoutScope | null): void {
  scope = next;
}

/** The session of the focused chat pane of the dock on screen, null without a dock. */
export function focusedSessionOfDock(): string | null {
  if (scope === null) {
    return null;
  }
  const id = getFocusedPane();
  return id === null ? null : (getLayout(scope).panes[id]?.sessionId ?? null);
}

/** Focus a session: its pane when the dock shows it, else the address (which opens it). */
export function openBlocked(sessionId: string): void {
  if (scope !== null) {
    const doc = getLayout(scope);
    const pane = Object.entries(doc.panes).find(([, ref]) => ref.sessionId === sessionId);
    if (pane !== undefined) {
      updateLayout(scope, (current) => (current.active === pane[0] ? current : focusPane(current, pane[0])));
      return;
    }
  }
  navigate(pathFor(SESSION_ROUTE, { id: sessionId }));
}

/** Go to the next session that waits on a person (usable from the keyboard layer); false when none does. */
export function jumpToNextBlocked(): boolean {
  const next = nextBlocked(attentionOf(latest).order, focusedSessionOfDock());
  if (next === null) {
    return false;
  }
  openBlocked(next);
  return true;
}

export function useAttention() {
  const waiting = useWaiting();
  const items = useMemo<readonly (Ask & { readonly title: string })[]>(() => (waiting.data ?? []).map((item) => ({ sessionId: item.sessionId, askId: item.askId, title: item.title })), [waiting.data]);
  latest = items;
  const attention = useMemo(() => attentionOf(items), [items]);
  return { count: attention.count, items, attention, nextBlocked: (focused: string | null) => nextBlocked(attention.order, focused), jumpToNextBlocked };
}
