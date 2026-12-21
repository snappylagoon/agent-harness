import type { RawNotification } from "@agent-harness/client-sdk";
import type { Script } from "@agent-harness/client-sdk/testing";

import { NOTIFICATION_EVENTS } from "../features/notifications/Notifications";


const TITLES: Readonly<Record<string, string>> = {
  approval_needed: "Approval needed",
  question_waiting: "Question waiting",
  turn_finished: "Turn finished",
  turn_failed: "Turn failed",
};

type Row = { id: string; kind: string; title: string; sessionId: string | null; createdAt: string; seenAt: string | null; dismissedAt: string | null };
type Presence = { clientId: string; visible: boolean; focusedSessionId: string | null; typing: boolean };
type Viewer = { personId: string; clientId: string; focused: boolean; typing: boolean };

const DEMO_PERSON = "demo-user";
const TYPING_MS = 5_000;

export type DemoNotifications = {
  readonly script: Script;
  readonly raise: (kind: string, sessionId: string | null) => void;
  readonly publish: (type: string, data: Record<string, unknown>) => void;
  readonly watchPresence: (sessionId: string, signal: AbortSignal | undefined) => AsyncIterable<RawNotification>;
};

export function createNotifications(deps: { readonly nextId: (prefix: string) => string; readonly now: () => string; readonly publish: (type: string, data: Record<string, unknown>) => void }): DemoNotifications {
  const rows: Row[] = [];
  let preferences: Record<string, Record<string, boolean>> = {};
  const presence = new Map<string, Presence>();
  const typingUntil = new Map<string, number>();
  const watchers = new Set<() => void>();
  const notifyWatchers = (): void => {
    for (const wake of [...watchers]) {
      wake();
    }
  };
  const viewersOf = (sessionId: string): Viewer[] =>
    [...presence.values()]
      .filter((one) => one.focusedSessionId === sessionId)
      .map((one) => ({ personId: DEMO_PERSON, clientId: one.clientId, focused: true, typing: one.typing && (typingUntil.get(one.clientId) ?? 0) > Date.now() }));
  const publish = deps.publish;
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
        return { items: items.slice(0, typeof params.limit === "number" ? params.limit : 100).map((row) => ({ ...row, sessionTitle: row.sessionId === null ? null : "Demo session", sessionKind: row.sessionId === null ? null : "chat", projectName: null })), unseenCount: unseen().length };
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
      "notifications.hook_scripts.get": () => ({ available: false, scripts: [] }),
      "notifications.settings.set": (params) => {
        const next = params.preferences as Record<string, Record<string, boolean>>;
        preferences = Object.fromEntries([...new Set([...Object.keys(preferences), ...Object.keys(next)])].map((kind) => [kind, { ...preferences[kind], ...next[kind] }]));
        return { preferences };
      },
      "presence.set": (params) => {
        presence.delete(params.clientId as string);
        const clientId = params.clientId as string;
        const typing = params.typing === true && typeof params.focusedSessionId === "string";
        presence.set(clientId, { clientId, visible: params.visible === true, focusedSessionId: (params.focusedSessionId as string | null | undefined) ?? null, typing });
        if (typing) {
          typingUntil.set(clientId, Date.now() + TYPING_MS);
          setTimeout(notifyWatchers, TYPING_MS + 10);
        }
        notifyWatchers();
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
    watchPresence: async function* (sessionId, signal) {
      let counter = 0;
      let last = "";
      let wake: (() => void) | null = null;
      const poke = (): void => wake?.();
      watchers.add(poke);
      signal?.addEventListener("abort", poke);
      try {
        while (signal?.aborted !== true) {
          const viewers = viewersOf(sessionId);
          const text = JSON.stringify(viewers);
          if (counter === 0 || text !== last) {
            last = text;
            counter += 1;
            yield { cursor: String(counter), event: { kind: counter === 1 ? "snapshot" : "changed", viewers } };
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      } finally {
        watchers.delete(poke);
      }
    },
  };
}
