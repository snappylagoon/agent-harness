import { EventType } from "@agent-harness/event-bus";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";
import { userContent } from "./Commands";
import type { DemoCommandLine } from "./Commands";
import type { DemoSession, DemoTurn } from "./Backend";


const QUEUE_MAX_DEPTH = 20;
const LEASE_SECONDS = 120;

type DeliveryHold = { readonly state: "uncertain"; readonly attemptId: string; readonly cause: string };

type RequestOriginView = Record<string, unknown>;

export type DemoQueueInternalInput = {
  readonly kind: "assignment_result" | "assignment_question" | "background_result";
  readonly text: string;
  readonly outcome?: "done" | "failed" | "stopped" | "budget" | "lost";
  readonly jobId?: string;
  readonly sessionId?: string;
  readonly tool?: string;
  readonly steer?: boolean;
};

type Request = {
  id: string;
  sessionId: string;
  seq: number;
  content: { role: "user"; content: { kind: "text"; text: string; source?: { kind: string; name: string } }[] };
  authorId: string;
  authorKind: string;
  kind: string;
  disposition: string;
  state: string;
  options: Record<string, unknown>;
  reason: string | null;
  idempotencyKey: string | null;
  timelineId: string;
  appliedToTurnId: string | null;
  coalescedIntoId: string | null;
  expiresAt: string | null;
  createdAt: string;
  appliedAt: string | null;
  delivery: DeliveryHold | null;
  origin?: RequestOriginView | null;
};

type Waiting = { readonly request: Request; text: string; command?: DemoCommandLine; readonly timelineId: string; readonly settings: unknown; editedAt: string | null; promotedAt: string | null };
type Lease = { readonly id: string; readonly requestId: string; expiresAt: number };

export type QueueHooks = {
  running(sessionId: string): DemoTurn | undefined;
  begin(session: DemoSession, timelineId: string, text: string, settings: unknown, command?: DemoCommandLine): DemoTurn;
};

export type DemoQueue = {
  add(session: DemoSession, text: string, timelineId: string, settings: unknown, command?: DemoCommandLine, files?: readonly unknown[]): { readonly request: Request; readonly depth: number };
  addInternal(sessionId: string, input: DemoQueueInternalInput): { readonly request: Record<string, unknown> };
  hold(sessionId: string, text: string): { readonly request: Record<string, unknown> };
  drain(sessionId: string, endedTurn?: DemoTurn): void;
  readonly script: Script;
};

export function createQueue(context: DemoContext, hooks: QueueHooks): DemoQueue {
  const queues = new Map<string, Waiting[]>();
  const leases = new Map<string, Lease>();
  const resolutions = new Map<string, { readonly resolution: string; readonly replacementId: string | null }>();
  let seq = 0;
  const changed = (sessionId: string): void => context.publish?.(EventType.TurnQueueChanged, sessionId, { session_id: sessionId });

  const clock = (): number => Date.parse(context.now());
  const leaseOf = (sessionId: string): Lease | null => {
    const lease = leases.get(sessionId);
    if (lease !== undefined && lease.expiresAt <= clock()) {
      leases.delete(sessionId);
      return null;
    }
    return lease ?? null;
  };
  const listOf = (sessionId: string): Waiting[] => (queues.get(sessionId) ?? []).filter((waiting) => waiting.request.state === "queued");
  const isInternal = (request: Request): boolean => request.origin !== undefined && request.origin !== null;
  const userDepth = (sessionId: string): number => listOf(sessionId).filter((waiting) => !isInternal(waiting.request)).length;
  const refuseInternal = (request: Request): void => {
    if (isInternal(request)) {
      throw fail("not_user_request", `request ${request.id} is an automatic update and cannot be changed by hand`);
    }
  };

  const view = (waiting: Waiting): Record<string, unknown> => {
    const lease = leaseOf(waiting.request.sessionId);
    return {
      ...waiting.request,
      position: waiting.request.seq,
      editedAt: waiting.editedAt,
      promotedAt: waiting.promotedAt,
      lease: lease !== null && lease.requestId === waiting.request.id ? { holder: "demo-user", holderIsMe: true, expiresAt: new Date(lease.expiresAt).toISOString() } : null,
      origin: waiting.request.origin ?? null,
    };
  };

  const find = (sessionId: string, requestId: string): Waiting => {
    context.sessionOf(sessionId);
    const found = (queues.get(sessionId) ?? []).find((waiting) => waiting.request.id === requestId);
    if (found === undefined) {
      throw fail("request_not_found", `no request ${requestId} in this session`);
    }
    return found;
  };
  const queuedOf = (sessionId: string, requestId: string): Waiting => {
    const found = find(sessionId, requestId);
    if (found.request.state !== "queued") {
      throw fail("request_not_queued", `request ${requestId} is not waiting any more`);
    }
    return found;
  };

  const drain = (sessionId: string, endedTurn?: DemoTurn): void => {
    const session = context.sessions.get(sessionId);
    if (session === undefined) {
      return;
    }
    if (endedTurn !== undefined) {
      for (const waiting of listOf(sessionId)) {
        if (waiting.request.kind === "steer") {
          waiting.request.state = "applied";
          waiting.request.appliedToTurnId = endedTurn.id;
          waiting.request.appliedAt = context.now();
        }
      }
    }
    if (hooks.running(sessionId) !== undefined || leaseOf(sessionId) !== null) {
      return;
    }
    const next = listOf(sessionId)[0];
    if (next === undefined) {
      return;
    }
    void Promise.resolve().then(() => {
      const turn = hooks.begin(session, next.timelineId, next.text, next.settings, next.command);
      next.request.state = "applied";
      next.request.appliedToTurnId = turn.id;
      next.request.appliedAt = context.now();
    });
  };

  const script: Script = {
    "turns.queue.list": (params) => {
      const items = listOf(params.sessionId).map(view);
      return { items, nextCursor: null, depth: userDepth(params.sessionId) };
    },
    "turns.queue.withdraw": (params) => {
      const waiting = find(params.sessionId, params.requestId);
      refuseInternal(waiting.request);
      if (waiting.request.state !== "queued") {
        return { request: view(waiting), withdrawn: false };
      }
      const lease = leaseOf(params.sessionId);
      if (lease !== null && lease.requestId === waiting.request.id) {
        throw fail("queue_locked", "this message is being edited: save or cancel the edit first");
      }
      waiting.request.state = "withdrawn";
      changed(params.sessionId);
      return { request: view(waiting), withdrawn: true };
    },
    "turns.queue.promote": (params) => {
      const waiting = find(params.sessionId, params.requestId);
      refuseInternal(waiting.request);
      if (waiting.request.state === "queued" && waiting.request.kind === "steer" && waiting.promotedAt !== null) {
        return { request: view(waiting) };
      }
      if (waiting.request.state !== "queued" || waiting.request.kind !== "message") {
        throw fail("request_not_queued", `request ${waiting.request.id} is not a queued message`);
      }
      const lease = leaseOf(params.sessionId);
      if (lease !== null && lease.requestId === waiting.request.id) {
        throw fail("queue_locked", "this message is being edited");
      }
      const running = hooks.running(params.sessionId);
      if (running === undefined) {
        throw fail("nothing_to_steer", "no turn is running: this message is sent as the next turn");
      }
      if (/no.?steer/i.test(running.userText)) {
        throw fail("not_steerable", "the running turn takes no message before it ends");
      }
      waiting.request.kind = "steer";
      waiting.request.disposition = "inject";
      waiting.promotedAt = context.now();
      changed(params.sessionId);
      return { request: view(waiting) };
    },
    "turns.queue.move": (params) => {
      const waiting = queuedOf(params.sessionId, params.requestId);
      refuseInternal(waiting.request);
      if (waiting.request.kind !== "message") {
        throw fail("request_not_queued", `request ${waiting.request.id} is not a queued message`);
      }
      if (leaseOf(params.sessionId) !== null) {
        throw fail("queue_locked", "a message is being edited: save or cancel the edit first");
      }
      const all = queues.get(params.sessionId) ?? [];
      const slots = listOf(params.sessionId).filter((one) => one.request.kind === "message" && !isInternal(one.request));
      const rest = slots.filter((one) => one !== waiting);
      if (params.beforeRequestId !== null) {
        refuseInternal(find(params.sessionId, params.beforeRequestId).request);
      }
      const at = params.beforeRequestId === null ? rest.length : rest.findIndex((one) => one.request.id === params.beforeRequestId);
      if (at < 0) {
        throw fail("request_not_queued", `request ${params.beforeRequestId} is not a queued message`);
      }
      const order = [...rest.slice(0, at), waiting, ...rest.slice(at)];
      if (order.every((one, index) => one === slots[index])) {
        return { moved: false };
      }
      const seats = slots.map((one) => one.request.seq);
      order.forEach((one, index) => {
        one.request.seq = seats[index]!;
      });
      queues.set(params.sessionId, [...all].sort((a, b) => a.request.seq - b.request.seq));
      changed(params.sessionId);
      return { moved: true };
    },
    "turns.queue.edit.begin": (params) => {
      const waiting = queuedOf(params.sessionId, params.requestId);
      refuseInternal(waiting.request);
      if (waiting.request.kind !== "message") {
        throw fail("not_editable", "only a queued message can be edited; a steer is taken back and said again");
      }
      const held = leaseOf(params.sessionId);
      const expiresAt = clock() + LEASE_SECONDS * 1000;
      if (held !== null) {
        if (params.leaseId === undefined || params.leaseId !== held.id || held.requestId !== waiting.request.id) {
          throw fail("queue_locked", "the queue is being edited");
        }
        held.expiresAt = expiresAt;
        return { leaseId: held.id, expiresAt: new Date(expiresAt).toISOString(), request: view(waiting) };
      }
      if (params.leaseId !== undefined) {
        throw fail("queue_lease_lost", "that edit lease is gone");
      }
      const lease: Lease = { id: context.nextId("lease"), requestId: waiting.request.id, expiresAt };
      leases.set(params.sessionId, lease);
      changed(params.sessionId);
      return { leaseId: lease.id, expiresAt: new Date(expiresAt).toISOString(), request: view(waiting) };
    },
    "turns.queue.edit.commit": (params) => {
      const waiting = find(params.sessionId, params.requestId);
      refuseInternal(waiting.request);
      const held = leaseOf(params.sessionId);
      if (held === null || held.id !== params.leaseId || held.requestId !== waiting.request.id) {
        throw fail(leases.has(params.sessionId) ? "queue_lease_expired" : "queue_lease_lost", "that edit lease is gone");
      }
      if (waiting.request.state !== "queued") {
        throw fail("request_not_queued", `request ${waiting.request.id} is not waiting any more`);
      }
      if (String(params.message).trim() === "") {
        throw fail("empty_user_message", "a message cannot be empty");
      }
      waiting.text = String(params.message);
      delete waiting.command;
      waiting.request.content = { role: "user", content: [{ kind: "text", text: waiting.text }, ...waiting.request.content.content.filter((part) => (part.kind as string) === "file")] };
      waiting.editedAt = context.now();
      leases.delete(params.sessionId);
      changed(params.sessionId);
      drain(params.sessionId);
      return { request: view(waiting), turn: null };
    },
    "turns.queue.edit.cancel": (params) => {
      refuseInternal(find(params.sessionId, params.requestId).request);
      const held = leaseOf(params.sessionId);
      if (held === null || held.id !== params.leaseId) {
        return { released: false, turn: null };
      }
      leases.delete(params.sessionId);
      changed(params.sessionId);
      drain(params.sessionId);
      return { released: true, turn: null };
    },
    "turns.queue.resolve": (params) => {
      const waiting = find(params.sessionId, params.requestId);
      refuseInternal(waiting.request);
      const resolution = String(params.resolution);
      if (resolution !== "dismissed" && resolution !== "resent") {
        throw fail("invalid_input", `resolution must be 'dismissed' or 'resent'`);
      }
      if (resolution === "resent" && params.acknowledgeDuplicateRisk !== true) {
        throw fail("duplicate_risk_unacknowledged", "resending an uncertain steer may deliver the message twice: acknowledge the duplicate risk explicitly");
      }
      const seen = resolutions.get(waiting.request.id);
      if (seen !== undefined) {
        if (seen.resolution !== resolution) {
          throw fail("attempt_already_resolved", `request ${waiting.request.id} was already resolved as ${seen.resolution}`);
        }
        const replacement = seen.replacementId === null ? null : (queues.get(params.sessionId) ?? []).find((one) => one.request.id === seen.replacementId);
        return { request: view(waiting), replacement: replacement === undefined || replacement === null ? null : view(replacement), resolution, created: false, turn: null };
      }
      const hold = waiting.request.delivery;
      if (waiting.request.state !== "queued" || hold === null || hold.state !== "uncertain" || hold.attemptId !== params.attemptId) {
        throw fail("request_not_uncertain", `request ${params.requestId} has no uncertain delivery attempt ${params.attemptId}`);
      }
      if (resolution === "resent" && waiting.request.kind !== "steer") {
        throw fail("request_not_a_steer", `request ${waiting.request.id} is not a steer`);
      }
      const replacement = resolution === "resent" ? (() => {
        seq += 1;
        const text = waiting.text;
        const request: Request = {
          id: context.nextId("req"),
          sessionId: params.sessionId,
          seq,
          content: { role: "user", content: userContent(text, waiting.command) },
          authorId: waiting.request.authorId,
          authorKind: waiting.request.authorKind,
          kind: "message",
          disposition: "next_turn",
          state: "queued",
          options: {},
          reason: null,
          idempotencyKey: null,
          timelineId: waiting.timelineId,
          appliedToTurnId: null,
          coalescedIntoId: null,
          expiresAt: null,
          createdAt: context.now(),
          appliedAt: null,
          delivery: null,
        };
        const next: Waiting = { request, text, ...(waiting.command === undefined ? {} : { command: waiting.command }), timelineId: waiting.timelineId, settings: waiting.settings, editedAt: null, promotedAt: null };
        queues.set(params.sessionId, [...(queues.get(params.sessionId) ?? []), next].sort((a, b) => a.request.seq - b.request.seq));
        return next;
      })() : null;
      waiting.request.state = "withdrawn";
      waiting.request.delivery = null;
      resolutions.set(waiting.request.id, { resolution, replacementId: replacement?.request.id ?? null });
      changed(params.sessionId);
      if (replacement !== null) {
        drain(params.sessionId);
      }
      return { request: view(waiting), replacement: replacement === null ? null : view(replacement!), resolution, created: replacement !== null, turn: null };
    },
  };

  return {
    hold(sessionId, text) {
      const session = context.sessionOf(sessionId);
      seq += 1;
      const request: Request = {
        id: context.nextId("req"),
        sessionId,
        seq,
        content: { role: "user", content: userContent(text) },
        authorId: "demo-user",
        authorKind: "user",
        kind: "steer",
        disposition: "inject",
        state: "queued",
        options: { taken_by_turn: "turn-demo" },
        reason: null,
        idempotencyKey: null,
        timelineId: session.activeTimelineId,
        appliedToTurnId: null,
        coalescedIntoId: null,
        expiresAt: null,
        createdAt: context.now(),
        appliedAt: null,
        delivery: { state: "uncertain", attemptId: context.nextId("attempt"), cause: "ambiguous_write" },
      };
      const waiting: Waiting = { request, text, timelineId: session.activeTimelineId, settings: null, editedAt: null, promotedAt: null };
      queues.set(sessionId, [...(queues.get(sessionId) ?? []), waiting]);
      changed(sessionId);
      return { request: view(waiting) };
    },
    add(session, text, timelineId, settings, command, files = []) {
      const waiting = queues.get(session.id) ?? [];
      if (userDepth(session.id) >= QUEUE_MAX_DEPTH) {
        throw fail("queue_full", `the queue holds ${QUEUE_MAX_DEPTH} messages`);
      }
      seq += 1;
      const request: Request = {
        id: context.nextId("req"),
        sessionId: session.id,
        seq,
        content: { role: "user", content: [...userContent(text, command), ...(files as Request["content"]["content"])] },
        authorId: "demo-user",
        authorKind: "user",
        kind: "message",
        disposition: "next_turn",
        state: "queued",
        options: {},
        reason: null,
        idempotencyKey: null,
        timelineId,
        appliedToTurnId: null,
        coalescedIntoId: null,
        expiresAt: null,
        createdAt: context.now(),
        appliedAt: null,
        delivery: null,
      };
      waiting.push({ request, text, ...(command === undefined ? {} : { command }), timelineId, settings, editedAt: null, promotedAt: null });
      queues.set(session.id, waiting);
      changed(session.id);
      return { request, depth: userDepth(session.id) };
    },
    addInternal(sessionId, input) {
      const session = context.sessionOf(sessionId);
      seq += 1;
      const result = input.kind !== "assignment_question";
      const origin: RequestOriginView = {
        kind: input.kind,
        outcome: result ? (input.outcome ?? "done") : null,
        jobId: input.jobId ?? (result ? context.nextId("job") : null),
        sessionId: input.sessionId ?? (input.kind === "background_result" ? null : context.nextId("ses")),
        tool: input.tool ?? "builder",
      };
      const steer = input.steer === true;
      const request: Request = {
        id: context.nextId("req"),
        sessionId,
        seq,
        content: { role: "user", content: userContent(input.text) },
        authorId: "agent-host",
        authorKind: "service",
        kind: steer ? "steer" : "message",
        disposition: steer ? "inject" : "next_turn",
        state: "queued",
        options: {},
        reason: null,
        idempotencyKey: null,
        timelineId: session.activeTimelineId,
        appliedToTurnId: null,
        coalescedIntoId: null,
        expiresAt: null,
        createdAt: context.now(),
        appliedAt: null,
        delivery: null,
        origin,
      };
      const waiting: Waiting = { request, text: input.text, timelineId: session.activeTimelineId, settings: null, editedAt: null, promotedAt: null };
      queues.set(sessionId, [...(queues.get(sessionId) ?? []), waiting].sort((a, b) => a.request.seq - b.request.seq));
      changed(sessionId);
      return { request: view(waiting) };
    },
    drain,
    script,
  };
}
