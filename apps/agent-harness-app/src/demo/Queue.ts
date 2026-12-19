import { EventType } from "@agent-harness/event-bus";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";
import { userContent } from "./Commands";
import type { DemoCommandLine } from "./Commands";
import type { DemoSession, DemoTurn } from "./Backend";

// The demo's queue (the engine's, in small): messages sent while a turn runs wait in order and start one at a time when it ends. It also does what
// the engine does for editing: `turns.queue.promote` makes a queued message a steer of the running turn, `turns.queue.edit.*` takes, renews, commits
// and releases the one edit lease of a session, and while a lease is live nothing drains (it resumes at the release, or when the lease runs out).
// A steer is applied when the running turn ends (the demo has no "next step"), then it is `applied` like the engine's.

const QUEUE_MAX_DEPTH = 20; // the engine's `queue.maxDepth`
const LEASE_SECONDS = 120; // the engine's `queue.editLeaseSeconds`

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
};

type Waiting = { readonly request: Request; text: string; command?: DemoCommandLine; readonly timelineId: string; readonly settings: unknown; editedAt: string | null; promotedAt: string | null };
type Lease = { readonly id: string; readonly requestId: string; expiresAt: number };

export type QueueHooks = {
  /** The turn of the session that has not ended, if any. */
  running(sessionId: string): DemoTurn | undefined;
  /** Start a turn for a message that waited. */
  begin(session: DemoSession, timelineId: string, text: string, settings: unknown, command?: DemoCommandLine): DemoTurn;
};

export type DemoQueue = {
  /** Keep a message behind the running turn; its request, and how many wait. */
  add(session: DemoSession, text: string, timelineId: string, settings: unknown, command?: DemoCommandLine): { readonly request: Request; readonly depth: number };
  /** The turn ended (or an edit did): apply what steers it, and start the next message if nothing holds the queue. */
  drain(sessionId: string, endedTurn?: DemoTurn): void;
  readonly script: Script;
};

export function createQueue(context: DemoContext, hooks: QueueHooks): DemoQueue {
  const queues = new Map<string, Waiting[]>();
  const leases = new Map<string, Lease>();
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

  const view = (waiting: Waiting): Record<string, unknown> => {
    const lease = leaseOf(waiting.request.sessionId);
    return {
      ...waiting.request,
      position: waiting.request.seq,
      editedAt: waiting.editedAt,
      promotedAt: waiting.promotedAt,
      lease: lease !== null && lease.requestId === waiting.request.id ? { holder: "demo-user", holderIsMe: true, expiresAt: new Date(lease.expiresAt).toISOString() } : null,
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
      // a steer its turn did not take before it ended was applied at its end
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
    // A later tick, so the ended turn's own callers finish first.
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
      return { items, nextCursor: null, depth: items.length };
    },
    "turns.queue.withdraw": (params) => {
      const waiting = find(params.sessionId, params.requestId);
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
      // a harness that reads its prompt once takes no steer: a turn whose message says so shows that refusal
      if (/no.?steer/i.test(running.userText)) {
        throw fail("not_steerable", "the running turn takes no message before it ends");
      }
      waiting.request.kind = "steer";
      waiting.request.disposition = "inject";
      waiting.promotedAt = context.now();
      changed(params.sessionId);
      return { request: view(waiting) };
    },
    "turns.queue.edit.begin": (params) => {
      const waiting = queuedOf(params.sessionId, params.requestId);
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
      // the edit box held the typed line: the demo does not expand it again, so the message is plain text now
      delete waiting.command;
      waiting.request.content = { role: "user", content: [{ kind: "text", text: waiting.text }] };
      waiting.editedAt = context.now();
      leases.delete(params.sessionId);
      changed(params.sessionId);
      drain(params.sessionId);
      return { request: view(waiting), turn: null };
    },
    "turns.queue.edit.cancel": (params) => {
      find(params.sessionId, params.requestId);
      const held = leaseOf(params.sessionId);
      if (held === null || held.id !== params.leaseId) {
        return { released: false, turn: null };
      }
      leases.delete(params.sessionId);
      changed(params.sessionId);
      drain(params.sessionId);
      return { released: true, turn: null };
    },
  };

  return {
    add(session, text, timelineId, settings, command) {
      const waiting = queues.get(session.id) ?? [];
      if (listOf(session.id).length >= QUEUE_MAX_DEPTH) {
        throw fail("queue_full", `the queue holds ${QUEUE_MAX_DEPTH} messages`);
      }
      seq += 1;
      const request: Request = {
        id: context.nextId("req"),
        sessionId: session.id,
        seq,
        content: { role: "user", content: userContent(text, command) },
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
      };
      waiting.push({ request, text, ...(command === undefined ? {} : { command }), timelineId, settings, editedAt: null, promotedAt: null });
      queues.set(session.id, waiting);
      changed(session.id);
      return { request, depth: listOf(session.id).length };
    },
    drain,
    script,
  };
}
