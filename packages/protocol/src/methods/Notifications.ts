import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Count, Id, Timestamp } from "../wire/Primitives";

// Notifications on the wire (docs/EVENT_BUS.md, "Notifications"): the in-app inbox, the per kind and per channel preferences, and the presence a client reports so
// that exactly one client shows the OS notice. A row carries ids and a fixed kind and title, never content.

const str = z.string();

export const NotificationView = z.object({
  id: Id,
  kind: str.meta({ description: "approval_needed, question_waiting, turn_finished, turn_failed or self_edit_approval" }),
  title: str.meta({ description: "The fixed title of the kind" }),
  session_id: Id.nullable(),
  created_at: Timestamp,
  seen_at: Timestamp.nullable(),
  dismissed_at: Timestamp.nullable(),
});

/** Kind to channel (`inbox`, `os`, `webhook`) to on or off. A key left out keeps its value (everything is on by default). */
export const NotificationPreferencesView = z.record(str, z.record(str, z.boolean()));

export const notifications = methodsOf([
  defineMethod({
    method: "notifications.list",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/notifications`, status: 200 },
    summary: "The inbox: the notifications of the sessions the caller may view, newest first, with the unseen count",
    params: z.strictObject({
      include_seen: z.boolean().default(false),
      limit: z.number().int().min(1).max(100).default(100),
    }),
    result: z.object({ items: z.array(NotificationView), unseen_count: Count }),
    errors: [],
    scope: Scope.NotificationsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "notifications.mark_seen",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/notifications/seen`, status: 200 },
    summary: "Mark notifications seen (`ids`, or `all`); every window clears its badge on the `notification.seen` event",
    params: z.strictObject({ ids: z.array(Id).min(1).max(500).optional(), all: z.boolean().default(false) }),
    result: z.object({ marked: Count }),
    errors: [],
    scope: Scope.NotificationsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "notifications.dismiss",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/notifications/dismiss`, status: 200 },
    summary: "Dismiss notifications: they leave the inbox (and count as seen)",
    params: z.strictObject({ ids: z.array(Id).min(1).max(500) }),
    result: z.object({ dismissed: Count }),
    errors: [],
    scope: Scope.NotificationsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "notifications.answer_self_edit",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/notifications/self-edit-answer`, status: 200 },
    summary: "Answer a self-edit approval card: approve or reject the candidate the `self_edit.approval_requested` event names (docs/SELF_EDIT.md)",
    params: z.strictObject({ approval_id: Id, decision: z.enum(["approve", "reject"]) }),
    result: z.object({ ok: z.literal(true) }),
    errors: ["self_edit_not_found", "self_edit_conflict"],
    scope: Scope.AdminOperator,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "notifications.settings.get",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/notifications/settings`, status: 200 },
    summary: "The caller's notification preferences: per kind and per channel, on or off",
    params: z.strictObject({}),
    result: z.object({ preferences: NotificationPreferencesView }),
    errors: [],
    scope: Scope.NotificationsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "notifications.settings.set",
    transport: "rest+ws",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/notifications/settings`, status: 200 },
    summary: "Change the caller's notification preferences (what is not named keeps its value); answers the whole set",
    params: z.strictObject({ preferences: NotificationPreferencesView }),
    result: z.object({ preferences: NotificationPreferencesView }),
    errors: [],
    scope: Scope.NotificationsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "presence.set",
    transport: "rest+ws",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/presence`, status: 200 },
    summary: "A client reports whether it is visible, which session it has focused and whether the person is typing there (a heartbeat every 15 s; the server forgets it after 45 s or when its socket closes; typing lapses after 5 s; a client id belongs to the first person that reports it)",
    params: z.strictObject({ client_id: Id, visible: z.boolean(), focused_session_id: Id.nullable().default(null), typing: z.boolean().default(false) }),
    result: z.object({ ok: z.literal(true) }),
    errors: ["presence_client_bound"],
    scope: Scope.NotificationsWrite,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
