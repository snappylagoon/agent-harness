import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";
import { EventType } from "@agent-harness/event-bus";
import { HookSound, SESSION_HOOK_NOTICES } from "@agent-harness/protocol/NotificationKinds";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { eventHubOf } from "../events/EventHub";
import { native } from "../../native/Native";
import { NoticeResult, reportNotice } from "../../native/NoticeResult";
import { useHashPath } from "../../router/Router";
import { focusedSessionOfDock, openBlocked } from "../attention/useAttention";
import { subscribeFocusedPane } from "../layout/FocusedPane";
import { onDockChange } from "../layout/useDockKeys";
import { parseWorkspaceRoute, WorkspaceRouteKind } from "../navigation/Routes";
import { markServerNotice } from "./AskNotices";
import { playHookSound, unlockHookSounds } from "./HookSounds";
import { typingSession } from "./Typing";


export type NotificationItem = MethodResult<"notifications.list">["items"][number];

export const NOTIFICATION_EVENTS = { pattern: "notification.*", created: "notification.created", seen: "notification.seen" } as const;
export const SELF_EDIT_EVENTS = { pattern: "self_edit.*", requested: EventType.SelfEditApprovalRequested, answered: EventType.SelfEditApprovalAnswered } as const;
export const PRESENCE_INTERVAL_MS = 15_000;


let windowClientId: string | null = null;

function randomHex(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function clientIdOfWindow(): string {
  windowClientId ??= `win-${randomHex()}`;
  return windowClientId;
}

export function resetClientIdOfWindow(): void {
  windowClientId = null;
}

export function useNotifications() {
  const client = useClient();
  return useQuery({
    queryKey: keys.notifications.list,
    queryFn: async () => await client.notifications.list({}),
  });
}

function useInvalidateInbox(): () => Promise<void> {
  const queries = useQueryClient();
  return () => queries.invalidateQueries({ queryKey: keys.notifications.list });
}

export function useMarkSeen() {
  const client = useClient();
  const refresh = useInvalidateInbox();
  return useMutation({
    mutationFn: (target: { readonly ids: readonly string[] } | { readonly all: true }) => client.notifications.markSeen("all" in target ? { all: true } : { ids: [...target.ids] }),
    onSettled: refresh,
  });
}

export function useDismiss() {
  const client = useClient();
  const refresh = useInvalidateInbox();
  return useMutation({
    mutationFn: (ids: readonly string[]) => client.notifications.dismiss({ ids: [...ids] }),
    onSettled: refresh,
  });
}

export type CreatedData = { readonly notificationId: string; readonly kind: string; readonly sessionId: string | null; readonly osClientId: string | null };

export function createdOf(event: unknown): CreatedData | null {
  const item = event as { readonly type?: unknown; readonly data?: Record<string, unknown> } | null;
  if (item === null || typeof item !== "object" || item.type !== NOTIFICATION_EVENTS.created || item.data === undefined) {
    return null;
  }
  const { notification_id: id, kind, session_id: sessionId, os_client_id: osClientId } = item.data;
  return typeof id === "string" && typeof kind === "string"
    ? { notificationId: id, kind, sessionId: typeof sessionId === "string" ? sessionId : null, osClientId: typeof osClientId === "string" ? osClientId : null }
    : null;
}

export const isOsClient = (data: CreatedData, clientId: string): boolean => data.osClientId === clientId;

export async function showOsNotice(client: AgentClient, data: CreatedData, fixedTitle?: string): Promise<void> {
  markServerNotice(data.sessionId);
  const title = fixedTitle ?? (await client.notifications.list({ includeSeen: true })).items.find((item) => item.id === data.notificationId)?.title ?? data.kind;
  const sessionId = data.sessionId;
  await native.notify(title, "", sessionId === null ? undefined : () => openBlocked(sessionId));
}

export function useNotificationEvents(): void {
  const client = useClient();
  const refresh = useInvalidateInbox();
  const latest = useRef(refresh);
  const delivered = useRef(new Set<string>());
  latest.current = refresh;
  useEffect(
    () => {
      const unlock = (): void => {
        void unlockHookSounds().then(() => controller.abort()).catch(() => undefined);
      };
      const controller = new AbortController();
      window.addEventListener("pointerdown", unlock, { signal: controller.signal });
      window.addEventListener("keydown", unlock, { signal: controller.signal });
      const unsubscribe = eventHubOf(client).on("notification.", {
        onReset: () => void latest.current(),
        onEvent: (event) => {
          if (event.type !== NOTIFICATION_EVENTS.created && event.type !== NOTIFICATION_EVENTS.seen) return;
          void latest.current();
          const created = createdOf(event);
          if (created === null || delivered.current.has(created.notificationId)) return;
          delivered.current.add(created.notificationId);
          if (delivered.current.size > 256) delivered.current.delete(delivered.current.values().next().value!);
          const at = (event as { time?: unknown }).time;
          if (typeof at === "string" && Date.now() - Date.parse(at) > 30_000) {
            if (isOsClient(created, clientIdOfWindow())) reportNotice(NoticeResult.SkippedStale, created.kind);
            return;
          }
          const fields = event.data as Record<string, unknown> | undefined;
          const sound = fields?.["sound"];
          if (fields?.["sound_client_id"] === clientIdOfWindow() && (sound === HookSound.Default || sound === HookSound.Chime || sound === HookSound.Bell || sound === HookSound.Custom)) {
            const kind = SESSION_HOOK_NOTICES.find((one) => one === created.kind);
            if (kind !== undefined) void playHookSound(kind, sound).catch((error: unknown) => console.warn("Hook sound playback failed", error));
          }
          if (isOsClient(created, clientIdOfWindow())) {
            const title = fields?.["title"];
            void showOsNotice(client, created, typeof title === "string" ? title : undefined).catch((error: unknown) => reportNotice(NoticeResult.Failed, error));
          }
        },
      });
      return () => { controller.abort(); unsubscribe(); };
    },
    [client],
  );
}

export function focusedSessionOf(path: string): string | null {
  const parsed = parseWorkspaceRoute(path);
  if (parsed.kind === WorkspaceRouteKind.LegacySession) return parsed.sessionId;
  if (parsed.kind === WorkspaceRouteKind.Workspace && parsed.selection.kind === "session") return parsed.selection.sessionId;
  return null;
}

export function usePresence(): void {
  const client = useClient();
  const path = useHashPath();
  const sessionId = focusedSessionOf(path);
  const latest = useRef(sessionId);
  latest.current = sessionId;
  useEffect(() => {
    const report = (): void => {
      const focused = typeof document.hasFocus === "function" ? document.hasFocus() : true;
      const activeSession = focusedSessionOfDock() ?? latest.current;
      void client.presence
        .set({ clientId: clientIdOfWindow(), visible: document.visibilityState === "visible", focusedSessionId: focused ? activeSession : null, typing: focused && activeSession !== null && typingSession() === activeSession })
        .catch(() => undefined);
    };
    report();
    const timer = setInterval(report, PRESENCE_INTERVAL_MS);
    const stopPane = subscribeFocusedPane(report);
    const stopDock = onDockChange(report);
    document.addEventListener("visibilitychange", report);
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    return () => {
      clearInterval(timer);
      stopPane();
      stopDock();
      document.removeEventListener("visibilitychange", report);
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
    };
  }, [client, sessionId]);
}
