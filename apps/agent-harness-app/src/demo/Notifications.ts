import type { Script } from "@agent-harness/client-sdk/testing";

import { NOTIFICATION_EVENTS } from "../features/notifications/Notifications";

// The demo's inbox, presence and notification events, in memory: what `notifications.*`, `presence.set` and `events.subscribe` (of `notification.*`) do on a
// host. `raise` is what the demo calls when an approval is asked: it adds an inbox row and publishes `notification.created`, naming as the OS client the most
// recently reported window that is visible but does not have that chat open (a hidden window shows no notice here: the host's rule is in docs/EVENT_BUS.md).

const TITLES: Readonly<Record<string, string>> = {
  approval_needed: "Approval needed",
  question_waiting: "Question waiting",
  turn_finished: "Turn finished",
  turn_failed: "Turn failed",
};

type Row = { id: string; kind: string; title: string; sessionId: string | null; createdAt: string; seenAt: string | null; dismissedAt: string | null };
type Presence = { clientId: string; visible: boolean; focusedSessionId: string | null };

export type DemoNotifications = {
  readonly script: Script;
  /** A notification of a kind for a session (inbox row and `notification.created`). */
  readonly raise: (kind: string, sessionId: string | null) => void;
  /** Publish a bus event as the host would (a test plays another client's `notification.seen`). */
  readonly publish: (type: string, data: Record<string, unknown>) => void;
};

export function createNotifications(deps: { readonly nextId: (prefix: string) => string; readonly now: () => string; readonly publish: (type: string, data: Record<string, unknown>) => void }): DemoNotifications {
  const rows: Row[] = [];
  let preferences: Record<string, Record<string, boolean>> = {};
  const presence = new Map<string, Presence>();
  const publish = deps.publish; // the demo's bus: `events.subscribe` is a view over its log
  const unseen = (): Row[] => rows.filter((row) => row.seenAt === null && row.dismissedAt === null);

  const markSeen = (ids: readonly string[]): number => {
    const marked = rows.filter((row) => ids.includes(row.id) && row.seenAt === null);
    for (const row of marked) {
      row.seenAt = deps.now();
    }
    if (marked.length > 0) {
      publish(NOTIFICATION_EVENTS.seen, { notification_ids: marked.map((row) => row.id) });
    }
    return marked.length;
  };

  return {
    script: {
      "notifications.list": (params) => {
        const items = rows.filter((row) => row.dismissedAt === null && (params.includeSeen === true || row.seenAt === null)).slice().reverse();
        return { items: items.slice(0, typeof params.limit === "number" ? params.limit : 100), unseenCount: unseen().length };
      },
      "notifications.mark_seen": (params) => ({ marked: markSeen(params.all === true ? unseen().map((row) => row.id) : ((params.ids as string[] | undefined) ?? [])) }),
      "notifications.dismiss": (params) => {
        const ids = params.ids as string[];
        const gone = rows.filter((row) => ids.includes(row.id) && row.dismissedAt === null);
        markSeen(ids);
        for (const row of gone) {
          row.dismissedAt = deps.now();
        }
        return { dismissed: gone.length };
      },
      "notifications.settings.get": () => ({ preferences }),
      "notifications.settings.set": (params) => {
        const next = params.preferences as Record<string, Record<string, boolean>>;
        preferences = Object.fromEntries([...new Set([...Object.keys(preferences), ...Object.keys(next)])].map((kind) => [kind, { ...preferences[kind], ...next[kind] }]));
        return { preferences };
      },
      "presence.set": (params) => {
        presence.delete(params.clientId as string);
        presence.set(params.clientId as string, { clientId: params.clientId as string, visible: params.visible === true, focusedSessionId: (params.focusedSessionId as string | null | undefined) ?? null });
        return { ok: true };
      },
    },
    raise: (kind, sessionId) => {
      const row: Row = { id: deps.nextId("note"), kind, title: TITLES[kind] ?? kind, sessionId, createdAt: deps.now(), seenAt: null, dismissedAt: null };
      rows.push(row);
      const target = [...presence.values()].reverse().find((one) => one.visible && one.focusedSessionId !== sessionId);
      publish(NOTIFICATION_EVENTS.created, { notification_id: row.id, kind, session_id: sessionId, os_client_id: target?.clientId ?? null });
    },
    publish,
  };
}
