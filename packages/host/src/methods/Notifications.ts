
import { NOTIFICATION_TITLES, NotificationKind } from "@agent-harness/agent";
import { AiErrorCode, IssueActorKind, SelfEditPhase, SelfEditChildState, type AiCaller } from "@agent-harness/core";
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { canConfigureTypes, eligibleApprovers, loadSession, SessionAction, SessionNotFound, SessionConflict } from "@agent-harness/sessions/services";
import { NotificationSessionKind } from "@agent-harness/protocol/NotificationKinds";
import { isCouncilConversation } from "@agent-harness/plugin-council";
import { canSessionDo, canViewSession } from "./SessionAccess";
import { EventType } from "@agent-harness/event-bus";
import type { ConsumerFactory } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import { NotificationService, repositoryPreferences } from "@agent-harness/notifications";
import type { RecipientContext } from "@agent-harness/notifications";
import type { NotificationPreferences, Presence, PreferencesStore, PresenceReport, PresenceViewer } from "@agent-harness/notifications";
import type { INotificationRepository, NotificationRecord, EventUnit } from "@agent-harness/storage";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { OpsHost } from "./Context";

export const NOTIFICATION_PREFERENCES_ENV = "AGENT_HARNESS_NOTIFICATION_PREFERENCES";

export type NotificationView = {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly sessionId: string | null;
  readonly sessionTitle: string | null;
  readonly sessionKind: NotificationSessionKind | null;
  readonly projectName: string | null;
  readonly createdAt: Date;
  readonly seenAt: Date | null;
  readonly dismissedAt: Date | null;
};
export type ListNotificationsInput = { readonly caller: AiCaller; readonly includeSeen?: boolean; readonly limit?: number };
export type ListNotificationsOutput = { readonly items: readonly NotificationView[]; readonly unseenCount: number };
export type MarkNotificationsSeenInput = { readonly caller: AiCaller; readonly ids: readonly string[] | null };
export type DismissNotificationsInput = { readonly caller: AiCaller; readonly ids: readonly string[] };
export type PresenceInput = PresenceReport & { readonly caller: AiCaller };
export type WatchPresenceInput = { readonly caller: AiCaller; readonly sessionId: string; readonly signal?: AbortSignal };
export type PresenceWatchItem = { readonly kind: "snapshot" | "changed"; readonly viewers: readonly PresenceViewer[] };
export const SELF_EDIT_DECISIONS = { Approve: "approve", Reject: "reject" } as const;
export type SelfEditDecision = (typeof SELF_EDIT_DECISIONS)[keyof typeof SELF_EDIT_DECISIONS];
export type AnswerSelfEditInput = { readonly caller: AiCaller; readonly approvalId: string; readonly decision: SelfEditDecision };

export async function answerSelfEditOf(bus: Bus, input: Pick<AnswerSelfEditInput, "approvalId" | "decision">): Promise<void> {
  await bus.publish({ type: EventType.SelfEditApprovalAnswered, source: "host", subject: null, data: { approval_id: input.approvalId, decision: input.decision } });
}
export async function answerSelfEditFor(host: OpsHost, bus: Bus, input: AnswerSelfEditInput): Promise<void> {
  await host.withEnv(async env => {
    const request = await (env.uow as unknown as EventUnit).eventLog.get(input.approvalId);
    const hidden = () => new SessionNotFound(AiErrorCode.SelfEditNotFound, "self-edit approval not found");
    if (!request || request.type !== EventType.SelfEditApprovalRequested || request.data.approval_id !== input.approvalId || !canConfigureTypes(env.access, input.caller)) throw hidden();
    const data = request.data;
    let scope: Record<string, unknown> = {};
    if (["session_id", "job_id", "attempt", "evidence"].some(key => key in data)) {
      if (typeof data.session_id !== "string" || typeof data.job_id !== "string" || !Number.isSafeInteger(data.attempt) || !data.evidence || typeof data.evidence !== "object") throw hidden();
      const session = await env.uow.sessions.get(data.session_id);
      if (!session || !(await canViewSession(host, env, input.caller, session)) || !(await canSessionDo(host, env, input.caller, session, SessionAction.Admin))) throw hidden();
      const job = await env.uow.selfEditJobs.get(host.tenant, data.job_id);
      const proof = data.evidence as Record<string, unknown>;
      if (!job || job.sessionId !== session.id) throw hidden();
      if (job.attempt !== data.attempt || job.phase !== SelfEditPhase.Proving || job.finalReviewer.state !== SelfEditChildState.Bound || Date.parse(job.deadline) <= env.clock.now().getTime() ||
        proof.base_sha !== job.integration.integrationBaseSha || proof.candidate_sha !== job.integration.candidateSha || proof.merge_sha !== job.integration.mergeSha || proof.tree_sha !== job.integration.treeSha ||
        typeof proof.artifact_digest !== "string" || !/^[a-f0-9]{64}$/.test(proof.artifact_digest) || typeof proof.policy_digest !== "string" || !/^[a-f0-9]{64}$/.test(proof.policy_digest)) throw new SessionConflict(AiErrorCode.SelfEditConflict, "self-edit approval is stale");
      scope = { session_id: session.id, job_id: job.jobId, attempt: job.attempt, evidence: {
        base_sha: proof.base_sha, candidate_sha: proof.candidate_sha, merge_sha: proof.merge_sha, tree_sha: proof.tree_sha,
        artifact_digest: proof.artifact_digest, policy_digest: proof.policy_digest,
      } };
    }
    if (!Object.values(SELF_EDIT_DECISIONS).includes(input.decision)) throw new SessionConflict(AiErrorCode.SelfEditConflict, "invalid self-edit approval decision");
    await bus.publish({ type: EventType.SelfEditApprovalAnswered, source: "host", subject: typeof scope.job_id === "string" ? scope.job_id : null,
      data: { approval_id: input.approvalId, decision: input.decision, ...scope } }, env.uow);
  });
}

const inboxOf = (env: { readonly uow: unknown }): INotificationRepository => (env.uow as { readonly notifications: INotificationRepository }).notifications;

export function hostNotificationRepository(host: Pick<OpsHost, "withEnv" | "withReadEnv">): INotificationRepository {
  return {
    add: (record) => host.withEnv((env) => inboxOf(env).add(record)),
    get: (id) => host.withReadEnv((env) => inboxOf(env).get(id)),
    findUnseen: (kind, subject) => host.withReadEnv((env) => inboxOf(env).findUnseen(kind, subject)),
    list: (options) => host.withReadEnv((env) => inboxOf(env).list(options)),
    unseenCount: () => host.withReadEnv((env) => inboxOf(env).unseenCount()),
    markSeen: (ids, at) => host.withEnv((env) => inboxOf(env).markSeen(ids, at)),
    dismiss: (id, at) => host.withEnv((env) => inboxOf(env).dismiss(id, at)),
    addRecipients: (id, people) => host.withEnv((env) => inboxOf(env).addRecipients(id, people)),
    listForPerson: (person, options) => host.withReadEnv((env) => inboxOf(env).listForPerson(person, options)),
    unseenCountFor: (person) => host.withReadEnv((env) => inboxOf(env).unseenCountFor(person)),
    markSeenFor: (person, ids, at) => host.withEnv((env) => inboxOf(env).markSeenFor(person, ids, at)),
    dismissFor: (person, id, at) => host.withEnv((env) => inboxOf(env).dismissFor(person, id, at)),
    findUnseenFor: (person, kind, subject) => host.withReadEnv((env) => inboxOf(env).findUnseenFor(person, kind, subject)),
    getPreferences: (person) => host.withReadEnv((env) => inboxOf(env).getPreferences(person)),
    setPreferences: (person, rows) => host.withEnv((env) => inboxOf(env).setPreferences(person, rows)),
  };
}

export function filePreferences(path: string | undefined): PreferencesStore {
  let memory: unknown = null;
  return {
    get: async () => {
      if (path === undefined || path === "") {
        return memory;
      }
      try {
        return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as unknown) : null;
      } catch {
        return null;
      }
    },
    set: async (preferences) => {
      if (path === undefined || path === "") {
        memory = preferences;
        return;
      }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(preferences, null, 2));
    },
  };
}

export function notificationRecipients(host: Pick<OpsHost, "withEnv" | "withReadEnv" | "tenant">): RecipientContext {
  return {
    ownerOf: (sessionId) => host.withEnv(async env => (await env.uow.sessions.get(sessionId))?.ownerId ?? null),
    eligibleApproversOf: (event, sessionId) => host.withEnv(async env => {
      if (sessionId === null) return [];
      const askId = event.data["ask_id"];
      const ask = typeof askId === "string" ? (await env.uow.approvalAsks.pendingOf(sessionId)).find(one => one.askId === askId) : undefined;
      return await eligibleApprovers(env, { rootSessionId: ask?.rootSessionId ?? sessionId });
    }),
    issueOf: (issueId) => host.withEnv(async env => {
      const issue = await env.uow.issues.get(host.tenant, issueId);
      return issue === null ? null : {
        assigneeKind: issue.assigneeKind, assigneeRef: issue.assigneeRef,
        createdBy: issue.createdByKind === IssueActorKind.Person ? issue.createdByRef : null,
      };
    }),
  };
}

export async function startNotificationService(host: Pick<OpsHost, "withEnv" | "withReadEnv" | "tenant">, bus: Bus, presence: Presence, legacy: PreferencesStore): Promise<NotificationService> {
  const repository = hostNotificationRepository(host);
  const service = new NotificationService({
    bus: bus as Bus & { consumer: ConsumerFactory }, repository, presence, preferences: repositoryPreferences(repository, legacy),
    recipients: notificationRecipients(host),
    isSubagent: (sessionId) => host.withReadEnv(async env => (await env.uow.sessions.get(sessionId))?.parentSessionId != null),
    onDecision: ({ decision, ...fields }) => hostLog(HostLogLevel.Info, HostLogKind.Notice, { decision, ...fields }),
    tenant: async (sessionId) => sessionId === null ? null : host.withEnv(async env => (await env.uow.sessions.get(sessionId))?.tenant ?? null),
  });
  await service.start();
  return service;
}

async function visibleTo(host: OpsHost, caller: AiCaller, rows: readonly NotificationRecord[]): Promise<NotificationRecord[]> {
  return await host.withReadEnv(async (env) => {
    const kept: NotificationRecord[] = [];
    const seen = new Map<string, boolean>();
    for (const row of rows) {
      if (row.sessionId === null) {
        kept.push(row);
        continue;
      }
      if (!seen.has(row.sessionId)) {
        const session = await env.uow.sessions.get(row.sessionId);
        seen.set(row.sessionId, session !== null && (await canViewSession(host, env, caller, session)));
      }
      if (seen.get(row.sessionId) === true) {
        kept.push(row);
      }
    }
    return kept;
  });
}

export type NotificationSessionContext = { readonly title: string | null; readonly kind: NotificationSessionKind; readonly projectName: string | null };

const viewOf = (row: NotificationRecord, context: ReadonlyMap<string, NotificationSessionContext>): NotificationView => {
  const about = row.sessionId === null ? undefined : context.get(row.sessionId);
  return {
    id: row.id,
    kind: row.kind,
    title: NOTIFICATION_TITLES[row.kind as NotificationKind] ?? row.kind,
    sessionId: row.sessionId,
    sessionTitle: about?.title ?? null,
    sessionKind: about?.kind ?? null,
    projectName: about?.projectName ?? null,
    createdAt: row.createdAt,
    seenAt: row.seenAt,
    dismissedAt: row.dismissedAt,
  };
};

/** What each notification's session is: its title, whether it is a chat, a council, a project session or a sub-agent, and the project. */
export async function sessionContextOf(host: OpsHost, rows: readonly NotificationRecord[]): Promise<Map<string, NotificationSessionContext>> {
  const ids = [...new Set(rows.flatMap((row) => (row.sessionId === null ? [] : [row.sessionId])))];
  const found = new Map<string, NotificationSessionContext>();
  if (ids.length === 0) return found;
  await host.withReadEnv(async (env) => {
    for (const id of ids) {
      const session = await env.uow.sessions.get(id);
      if (session === null) continue;
      const bound = await env.uow.sessionProjects.get(id);
      const project = bound === null ? null : await env.uow.projects.get(session.tenant, bound.projectId);
      // Children resolve to SubAgent first; Council is the session-kind label of the council parent only.
      const kind = session.parentSessionId !== null ? NotificationSessionKind.SubAgent
        : isCouncilConversation(session) ? NotificationSessionKind.Council
        : project !== null ? NotificationSessionKind.Project
        : NotificationSessionKind.Chat;
      found.set(id, { title: session.title, kind, projectName: project?.name ?? null });
    }
  });
  return found;
}

export async function listNotificationsOf(host: OpsHost, service: NotificationService, input: ListNotificationsInput): Promise<ListNotificationsOutput> {
  const person = input.caller.id;
  const shown = await visibleTo(host, input.caller, await service.inbox.list(person, { includeSeen: input.includeSeen ?? false, ...(input.limit === undefined ? {} : { limit: input.limit }) }));
  const unseen = input.includeSeen === true ? await visibleTo(host, input.caller, await service.inbox.list(person, { includeSeen: false })) : shown;
  const context = await sessionContextOf(host, shown);
  return { items: shown.map((row) => viewOf(row, context)), unseenCount: unseen.length };
}

export async function markSeenOf(host: OpsHost, service: NotificationService, input: MarkNotificationsSeenInput): Promise<number> {
  const person = input.caller.id;
  const mine = new Set((await visibleTo(host, input.caller, await service.inbox.list(person, { includeSeen: input.ids !== null }))).map((row) => row.id));
  const ids = (input.ids ?? [...mine]).filter((id) => mine.has(id));
  return ids.length === 0 ? 0 : (await service.markSeen(person, ids)).length;
}

/** Viewing a session reads its notices, so an old unread one does not hold back the next. */
export async function markSessionNoticesSeenOf(service: NotificationService, person: string, sessionId: string): Promise<void> {
  const ids = (await service.inbox.list(person)).filter((row) => row.sessionId === sessionId).map((row) => row.id);
  if (ids.length > 0) {
    await service.markSeen(person, ids);
  }
}

export async function dismissOf(host: OpsHost, service: NotificationService, input: DismissNotificationsInput): Promise<number> {
  const person = input.caller.id;
  const mine = new Set((await visibleTo(host, input.caller, await service.inbox.list(person, { includeSeen: true }))).map((row) => row.id));
  let dismissed = 0;
  for (const id of input.ids) {
    if (mine.has(id) && (await service.dismiss(person, id)) !== null) {
      dismissed += 1;
    }
  }
  return dismissed;
}

export function mergePreferences(current: NotificationPreferences, change: Readonly<Record<string, Readonly<Record<string, boolean>>>>): NotificationPreferences {
  const next = structuredClone(current) as Record<string, Record<string, boolean>>;
  for (const [kind, channels] of Object.entries(change)) {
    if (next[kind] !== undefined) {
      Object.assign(next[kind], channels);
    }
  }
  return next as NotificationPreferences;
}

export async function* watchPresenceFor(host: OpsHost, presence: Presence, input: WatchPresenceInput): AsyncGenerator<PresenceWatchItem, void, undefined> {
  const mayView = async (): Promise<boolean> => {
    try {
      await host.withEnv((env) => loadSession(env, input.sessionId, input.caller, { action: SessionAction.View }));
      return true;
    } catch (error) {
      if (error instanceof SessionNotFound) return false;
      throw error;
    }
  };
  await host.withEnv((env) => loadSession(env, input.sessionId, input.caller, { action: SessionAction.View }));
  const pending: (readonly PresenceViewer[])[] = [];
  let wake: (() => void) | null = null;
  const notify = (): void => {
    const resume = wake;
    wake = null;
    resume?.();
  };
  const unsubscribe = presence.subscribe(input.sessionId, (viewers) => {
    pending.push(viewers);
    notify();
  });
  const onAbort = (): void => notify();
  input.signal?.addEventListener("abort", onAbort);
  try {
    yield { kind: "snapshot", viewers: presence.snapshot(input.sessionId) };
    while (input.signal?.aborted !== true) {
      const next = pending.shift();
      if (next === undefined) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      if (!(await mayView())) return;
      yield { kind: "changed", viewers: next };
    }
  } finally {
    unsubscribe();
    input.signal?.removeEventListener("abort", onAbort);
  }
}
