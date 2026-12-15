import type { AiCaller } from "@agent-harness/core";
import { canViewSession, isProjectMember } from "@agent-harness/host";
import type { DomainChange } from "@agent-harness/host";

import { pendingView } from "./Adapters";
import type { Params } from "./Bindings";
import type { CallContext } from "./Context";
import { canSee, changeItem, changeStream, parseAfter, snapshotItem } from "./Streams";
import type { StreamItem } from "./Streams";

// The five `*.watch` subscriptions as views over the host's bus (`host.changes`). Each item's cursor is the seq of its event, `after`
// resumes after one, and a gap marker tells a subscriber that fell below the retention floor. Each subscriber's own caller is checked
// per event: the bus tells everybody everything.

type Change<K extends DomainChange["kind"]> = Extract<DomainChange, { kind: K }>;

const who = (c: CallContext): AiCaller => c.caller.caller;

export function watchSessions(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const caller = who(c);
  const sessionId = p["sessionId"] as string | undefined;
  const after = parseAfter(p["after"]);
  return changeStream(
    c.host,
    c.signal,
    "sessions.watch",
    after,
    async () => {
      if (sessionId !== undefined) {
        await c.host.getSession({ caller, sessionId });
      }
      return [];
    },
    async (change) => {
      if (change.kind === "turn_changes" && (sessionId === undefined || change.sessionId === sessionId)) {
        // a turn's file changes: told to whoever may view the session
        return (await canSee(c.host, caller, change.sessionId)) ? changeItem("sessions.watch", { change: "turn_changes", sessionId: change.sessionId, turnId: change.turnId, files: change.files }, change) : null;
      }
      if (change.kind !== "session" || (sessionId !== undefined && change.sessionId !== sessionId)) {
        return null;
      }
      if (change.change === "deleted") {
        // the owner is told, and so is a member of the project the session was bound to (the tombstone names it)
        const told = change.tenant === c.host.tenant && (change.ownerId === caller.id || (change.projectId != null && (await c.host.withEnv(async (env) => isProjectMember(env, caller, change.projectId as string)))));
        return told ? changeItem("sessions.watch", { change: "deleted", session: { id: change.sessionId } }, change) : null;
      }
      return (await c.host.withEnv(async (env) => canViewSession(c.host, env, caller, change.session))) ? changeItem("sessions.watch", { change: change.change, session: change.session }, change) : null;
    },
  );
}

/** The turn-level item of a waiting turn (the shape `listWaiting` gives), as `approvals.watch` spells it. */
const turnEvent = (entry: { readonly sessionId: string; readonly turnId: string; readonly kind: string; readonly askId: string; readonly tool: string; readonly input: unknown; readonly title: string; readonly deadline: unknown }) => ({
  change: "raised",
  turn: { sessionId: entry.sessionId, turnId: entry.turnId, kind: entry.kind, askId: entry.askId, tool: entry.tool, input: entry.input, title: entry.title, deadline: entry.deadline },
});

export function watchApprovals(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const caller = who(c);
  const sessionId = p["sessionId"] as string | undefined;
  const after = parseAfter(p["after"]);
  return changeStream(
    c.host,
    c.signal,
    "approvals.watch",
    after,
    async (head) => {
      if (head === null) {
        return [];
      }
      const waiting = await c.host.listWaiting({ caller });
      const turns = waiting.items.filter((entry) => sessionId === undefined || entry.sessionId === sessionId).map((entry) => snapshotItem("approvals.watch", turnEvent(entry), head));
      const asks = sessionId === undefined ? [] : (await c.host.listPendingApprovals({ caller, sessionId })).map((ask) => snapshotItem("approvals.watch", { change: "raised", approval: ask }, head));
      return [...turns, ...asks];
    },
    async (change) => {
      if (change.kind === "turn_waiting") {
        if (sessionId !== undefined && change.sessionId !== sessionId) {
          return null;
        }
        // the waiting list is the caller's own view: a turn of a session the caller may not see is not in it
        const waiting = await c.host.listWaiting({ caller });
        const entry = waiting.items.find((candidate) => candidate.turnId === change.turnId && (change.askId === null || candidate.askId === change.askId));
        return entry === undefined ? null : changeItem("approvals.watch", turnEvent(entry), change);
      }
      if (change.kind !== "approval" || (sessionId !== undefined && !change.approval.path.includes(sessionId))) {
        return null;
      }
      return (await canSee(c.host, caller, change.sessionId)) ? changeItem("approvals.watch", { change: change.change, approval: pendingView(change.approval) }, change) : null;
    },
  );
}

export function watchJobs(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const caller = who(c);
  const sessionId = p["sessionId"] as string;
  const after = parseAfter(p["after"]);
  return changeStream(
    c.host,
    c.signal,
    "jobs.watch",
    after,
    async (head) => (head === null ? [] : (await c.host.listJobs({ caller, sessionId, states: ["running"] })).map((job) => snapshotItem("jobs.watch", { change: "started", job }, head))),
    async (change) => (change.kind === "job" && change.sessionId === sessionId && (await canSee(c.host, caller, sessionId)) ? changeItem("jobs.watch", { change: change.change, job: change.job }, change) : null),
  );
}

/** `ui.watch`: the served UI set may have changed. No snapshot and no check per subscriber: the event carries a revision only, the list does the scope check. */
export function watchUi(c: CallContext, p: Params = {}): AsyncGenerator<StreamItem, void, undefined> {
  return changeStream(
    c.host,
    c.signal,
    "ui.watch",
    parseAfter(p["after"]),
    async () => [],
    async (change) => (change.kind === "ui" ? changeItem("ui.watch", { revision: change.revision }, change) : null),
  );
}

export function watchMemory(c: CallContext, p: Params): AsyncGenerator<StreamItem, void, undefined> {
  const caller = who(c);
  const sessionId = p["sessionId"] as string | undefined;
  const after = parseAfter(p["after"]);
  return changeStream(
    c.host,
    c.signal,
    "memory.watch",
    after,
    async () => {
      if (sessionId !== undefined) {
        await c.host.getSession({ caller, sessionId });
      }
      return [];
    },
    async (change) => {
      if (change.kind !== "memory" || (sessionId !== undefined && change.sessionId !== sessionId) || !(await canSee(c.host, caller, change.sessionId))) {
        return null;
      }
      const { memory } = change;
      const present = <T>(value: T | null): T | undefined => (value === null ? undefined : value);
      return changeItem(
        "memory.watch",
        {
          id: memory.id,
          sessionId: memory.sessionId,
          action: memory.action,
          memoryIds: memory.memoryIds,
          at: memory.at,
          sourceTurnId: present(memory.sourceTurnId),
          oldStatement: present(memory.oldStatement),
          newStatement: present(memory.newStatement),
          by: present(memory.by),
        },
        change,
      );
    },
  );
}
