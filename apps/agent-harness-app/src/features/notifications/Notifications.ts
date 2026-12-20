import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";
import { EventType } from "@agent-harness/event-bus";
import { HookSound } from "@agent-harness/protocol/NotificationKinds";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { eventHubOf } from "../events/EventHub";
import { native } from "../../native/Native";
import { useHashPath } from "../../router/Router";
import { openBlocked } from "../attention/useAttention";
import { markServerNotice } from "./AskNotices";
import { playHookSound, unlockHookSounds } from "./HookSounds";
import { typingSession } from "./Typing";

// The inbox, its badge, the presence this window reports and the OS notice, all fed by the bus (`events.subscribe` of `notification.*`): nothing is
// polled. The server decides which window shows the OS notice (docs/EVENT_BUS.md): the event names it in `os_client_id`.

export type NotificationItem = MethodResult<"notifications.list">["items"][number];

/** The events of the inbox on the bus (the one home of these strings in the app). */
export const NOTIFICATION_EVENTS = { pattern: "notification.*", created: "notification.created", seen: "notification.seen" } as const;
/** The self-edit approval events (from `EventType` of the event-bus package, which the app may import: it has no engine index). */
export const SELF_EDIT_EVENTS = { pattern: "self_edit.*", requested: EventType.SelfEditApprovalRequested, answered: EventType.SelfEditApprovalAnswered } as const;
/** A window reports itself this often; the server forgets a client after 45 s. */
export const PRESENCE_INTERVAL_MS = 15_000;


let windowClientId: string | null = null;

// Not `newId` of `@agent-harness/core`: its barrel pulls Node's crypto into the browser build.
function randomHex(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The id of this window for presence and the OS notice: made once, kept in memory (a new window is a new client). */
export function clientIdOfWindow(): string {
  windowClientId ??= `win-${randomHex()}`;
  return windowClientId;
}

/** A test starts from a window it has not used. */
export function resetClientIdOfWindow(): void {
  windowClientId = null;
}

/** The inbox: the unseen, undismissed notifications of the sessions the person may view, newest first, with the unseen count. */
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

/** `notifications.mark_seen` for some ids, or for all of them. */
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

/** What `notification.created` carries (ids and small state only). */
export type CreatedData = { readonly notificationId: string; readonly kind: string; readonly sessionId: string | null; readonly osClientId: string | null };

/** Read the data of a `notification.created` event (snake_case on the wire); null when it is not one. */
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

/** Whether this window shows the OS notice: only the client the server chose. */
export const isOsClient = (data: CreatedData, clientId: string): boolean => data.osClientId === clientId;

/** The OS notice of a notification: its fixed title (from the inbox) and no body. */
export async function showOsNotice(client: AgentClient, data: CreatedData, fixedTitle?: string): Promise<void> {
  markServerNotice(data.sessionId);
  const title = fixedTitle ?? (await client.notifications.list({ includeSeen: true })).items.find((item) => item.id === data.notificationId)?.title ?? data.kind;
  const sessionId = data.sessionId;
  await native.notify(title, "", sessionId === null ? undefined : () => openBlocked(sessionId));
}

/**
 * Listen to `notification.*` on the window's one event stream (features/events/EventHub.ts): the inbox is read again on each event (so a `notification.seen`
 * from another window clears the badge here), at each (re)open and after a gap; a `notification.created` that names this window shows the OS notice.
 */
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
          if (typeof at === "string" && Date.now() - Date.parse(at) > 30_000) return;
          const fields = event.data as Record<string, unknown> | undefined;
          const sound = fields?.["sound"];
          if (fields?.["sound_client_id"] === clientIdOfWindow() && (sound === HookSound.Chime || sound === HookSound.Bell)) {
            playHookSound(sound);
          }
          if (isOsClient(created, clientIdOfWindow())) {
            const title = fields?.["title"];
            void showOsNotice(client, created, typeof title === "string" ? title : undefined).catch(() => undefined);
          }
        },
      });
      return () => { controller.abort(); unsubscribe(); };
    },
    [client],
  );
}

/** The session the open route shows, or null (`/sessions/:id`; `/sessions/all` is the list). */
export function focusedSessionOf(path: string): string | null {
  const found = /^\/sessions\/([^/?]+)/.exec(path);
  return found === null || found[1] === "all" ? null : decodeURIComponent(found[1]!);
}

/** Report this window's presence on each change and every 15 s while mounted: visible, and the open chat when the window has focus. The one place that sends it. */
export function usePresence(): void {
  const client = useClient();
  const path = useHashPath();
  const sessionId = focusedSessionOf(path);
  const latest = useRef(sessionId);
  latest.current = sessionId;
  useEffect(() => {
    const report = (): void => {
      const focused = typeof document.hasFocus === "function" ? document.hasFocus() : true;
      void client.presence
        .set({ clientId: clientIdOfWindow(), visible: document.visibilityState === "visible", focusedSessionId: focused ? latest.current : null, typing: focused && latest.current !== null && typingSession() === latest.current })
        .catch(() => undefined);
    };
    report();
    const timer = setInterval(report, PRESENCE_INTERVAL_MS);
    document.addEventListener("visibilitychange", report);
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", report);
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
    };
  }, [client, sessionId]);
}
