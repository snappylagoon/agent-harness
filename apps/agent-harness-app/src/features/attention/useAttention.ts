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


let scope: LayoutScope | null = null;
let latest: readonly Ask[] = [];

export function setJumpScope(next: LayoutScope | null): void {
  scope = next;
}

export function focusedSessionOfDock(): string | null {
  if (scope === null) {
    return null;
  }
  const id = getFocusedPane();
  return id === null ? null : (getLayout(scope).panes[id]?.sessionId ?? null);
}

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
