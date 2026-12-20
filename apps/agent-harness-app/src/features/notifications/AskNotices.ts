import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { EventType } from "@agent-harness/event-bus";
import { NotificationKind } from "@agent-harness/protocol/NotificationKinds";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { native } from "../../native/Native";
import { useHashPath } from "../../router/Router";
import { coalesceNotice, shouldNotice } from "../attention/Attention";
import { focusedSessionOfDock, openBlocked } from "../attention/useAttention";
import { useWaiting } from "../approvals/Approvals";
import { flagValue } from "../settings/Flags";
import { focusedSessionOf } from "./Notifications";


export const ASK_NOTICE = { burstMs: 1_500, serverWindowMs: 10_000 } as const;

const noticed = new Set<string>();
const serverNotices = new Map<string, number>();

export function markServerNotice(sessionId: string | null, at: number = Date.now()): void {
  if (sessionId !== null) {
    serverNotices.set(sessionId, at);
  }
}

export function resetAskNotices(): void {
  noticed.clear();
  serverNotices.clear();
}

const windowFocused = (): boolean => (typeof document.hasFocus === "function" ? document.hasFocus() : true);

export function useAskNotices(): void {
  const client = useClient();
  const preferences = useQuery({ queryKey: keys.notifications.settings, queryFn: () => client.notifications.settings.get({}), retry: false });
  const meta = useQuery({ queryKey: keys.meta.info, queryFn: () => client.meta.info(), retry: false });
  const waiting = useWaiting();
  const path = useHashPath();
  const routeSession = focusedSessionOf(path);
  const latest = useRef(routeSession);
  latest.current = routeSession;
  const pending = useRef<{ askId: string; sessionId: string; title: string; kind: "question" | "approval" }[]>([]);
  const noticePolicy = useRef({ preferences: preferences.data, meta: meta.data });
  noticePolicy.current = { preferences: preferences.data, meta: meta.data };
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const first = useRef(true);

  useEffect(() => {
    const items = waiting.data;
    if (items === undefined) {
      return;
    }
    if (first.current) {
      first.current = false;
      for (const item of items) {
        noticed.add(item.askId);
      }
      return;
    }
    if (!flagValue("askNotices")) {
      return;
    }
    const fresh = coalesceNotice(items, noticed).fresh;
    for (const item of items) {
      if (fresh.includes(item.askId)) {
        noticed.add(item.askId);
        pending.current.push({ askId: item.askId, sessionId: item.sessionId, title: item.title, kind: item.kind });
      }
    }
    if (pending.current.length === 0 || timer.current !== undefined) {
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = undefined;
      const burst = pending.current;
      pending.current = [];
      const now = Date.now();
      const focusedSession = focusedSessionOfDock() ?? latest.current;
      const { preferences, meta } = noticePolicy.current;
      const worth = burst.filter((ask) => {
        const kind = ask.kind === "question" ? NotificationKind.QuestionWaiting : NotificationKind.ApprovalNeeded;
        const type = ask.kind === "question" ? EventType.SessionQuestionAsked : EventType.SessionApprovalAsked;
        if (meta?.features.eventTypes?.includes(type)) return false;
        if (preferences?.preferences[kind]?.["os"] === false) return false;
        return shouldNotice({ windowFocused: windowFocused(), sessionIsFocusedPane: ask.sessionId === focusedSession })
          && now - (serverNotices.get(ask.sessionId) ?? -Infinity) > ASK_NOTICE.serverWindowMs;
      });
      const { title } = coalesceNotice(worth, new Set());
      if (title !== null) {
        const target = worth[0]!.sessionId;
        void native.notify(title, "", () => openBlocked(target)).catch(() => undefined);
      }
    }, ASK_NOTICE.burstMs);
  }, [waiting.data]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
}
