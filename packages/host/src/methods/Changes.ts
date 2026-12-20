
import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent, NewEvent } from "@agent-harness/event-bus";
import type { Session, SessionApprovalAsk, SessionJob, SessionMemoryChange } from "@agent-harness/sessions";
import type { OpsHost } from "./Context";
import { eventInHostTenant } from "./Events";

export type DomainChange =
  | { readonly seq: number; readonly kind: "session"; readonly change: "created" | "updated"; readonly sessionId: string; readonly tenant: string; readonly session: Session }
  | { readonly seq: number; readonly kind: "session"; readonly change: "deleted"; readonly sessionId: string; readonly tenant: string; readonly ownerId: string; readonly projectId?: string | null }
  | { readonly seq: number; readonly kind: "turn"; readonly change: "started" | "ended" | "failed" | "cancelled"; readonly sessionId: string; readonly turnId: string; readonly state: string }
  | { readonly seq: number; readonly kind: "turn_waiting"; readonly sessionId: string; readonly turnId: string; readonly reason: string; readonly askId: string | null }
  | { readonly seq: number; readonly kind: "turn_changes"; readonly sessionId: string; readonly turnId: string; readonly files: number }
  | { readonly seq: number; readonly kind: "approval"; readonly change: "raised" | "settled"; readonly sessionId: string; readonly approval: SessionApprovalAsk }
  | { readonly seq: number; readonly kind: "job"; readonly change: "started" | "settled"; readonly sessionId: string; readonly job: SessionJob }
  | { readonly seq: number; readonly kind: "memory"; readonly sessionId: string; readonly tenant: string; readonly memory: SessionMemoryChange }
  | { readonly seq: number; readonly kind: "ui"; readonly revision: number };

export type ChangeGap = { readonly kind: "gap"; readonly floor: number; readonly head: number };

export type ChangesOptions = {
  readonly after?: number;
  readonly signal?: AbortSignal;
};

export const CHANGE_TOPICS = ["session.**", "turn.**", "turn_changes.**", "job.**", "approval.**", "memory.**", "ui_plugin.**", "plugin.**"];

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const TURN_CHANGES: Readonly<Record<string, "started" | "ended" | "failed" | "cancelled">> = {
  [EventType.TurnStarted]: "started",
  [EventType.TurnEnded]: "ended",
  [EventType.TurnFailed]: "failed",
  [EventType.TurnCancelled]: "cancelled",
};

async function changeOf(host: OpsHost, uiRevision: () => number, event: BusEvent): Promise<DomainChange | null> {
  if (!eventInHostTenant(host, event)) return null;
  const { seq, type, data } = event;
  const sessionId = str(data["session_id"]);
  switch (type) {
    case EventType.SessionDeleted:
      return typeof data["owner_id"] !== "string" ? null : { seq, kind: "session", change: "deleted", sessionId: sessionId || (event.subject ?? ""), tenant: host.tenant, ownerId: data["owner_id"], ...(str(data["project_id"]) === "" ? {} : { projectId: str(data["project_id"]) }) };
    case EventType.SessionCreated:
    case EventType.SessionUpdated: {
      const session = await host.withEnv((env) => env.uow.sessions.get(sessionId));
      if (session === null || session.tenant !== host.tenant) {
        return null;
      }
      return { seq, kind: "session", change: type === EventType.SessionCreated ? "created" : "updated", sessionId, tenant: session.tenant, session };
    }
    case EventType.TurnWaiting:
    case EventType.SessionQuestionAsked:
    case EventType.SessionApprovalAsked:
      return { seq, kind: "turn_waiting", sessionId, turnId: str(data["turn_id"]), reason: str(data["reason"]), askId: typeof data["ask_id"] === "string" ? data["ask_id"] : null };
    case EventType.TurnStarted:
    case EventType.TurnEnded:
    case EventType.TurnFailed:
    case EventType.TurnCancelled:
      return { seq, kind: "turn", change: TURN_CHANGES[type] as "started", sessionId, turnId: str(data["turn_id"]), state: str(data["state"]) };
    case EventType.TurnChangesRecorded:
      return { seq, kind: "turn_changes", sessionId, turnId: str(data["turn_id"]), files: typeof data["files"] === "number" ? data["files"] : 0 };
    case EventType.JobStarted:
    case EventType.JobFinished:
    case EventType.JobFailed: {
      const job = await host.withEnv((env) => env.uow.jobs.get(str(data["job_id"])));
      return job === null ? null : { seq, kind: "job", change: type === EventType.JobStarted ? "started" : "settled", sessionId: job.sessionId, job };
    }
    case EventType.ApprovalAsked:
    case EventType.ApprovalSettled: {
      const approval = await host.withEnv((env) => env.uow.approvalAsks.get(str(data["approval_id"])));
      return approval === null ? null : { seq, kind: "approval", change: type === EventType.ApprovalAsked ? "raised" : "settled", sessionId: approval.rootSessionId, approval };
    }
    case EventType.MemoryChanged: {
      const changeId = str(data["change_id"]);
      const memory = (await host.withEnv((env) => env.uow.memories.changesOf(sessionId))).find((change) => change.id === changeId);
      return memory === undefined || memory.tenant !== host.tenant ? null : { seq, kind: "memory", sessionId: memory.sessionId, tenant: memory.tenant, memory };
    }
    case EventType.UiPluginInstalled:
    case EventType.UiPluginRemoved:
    case EventType.UiPluginChanged:
    case EventType.PluginEnabled:
    case EventType.PluginDisabled:
      return { seq, kind: "ui", revision: uiRevision() };
    default:
      return null;
  }
}

export async function* changesView(host: OpsHost, bus: Bus, uiRevision: () => number, options: ChangesOptions = {}): AsyncGenerator<DomainChange | ChangeGap, void, undefined> {
  for await (const item of bus.subscribe(CHANGE_TOPICS, { ...(options.after === undefined ? {} : { after: options.after }), ...(options.signal === undefined ? {} : { signal: options.signal }) })) {
    if ("kind" in item && item.kind === "gap") {
      yield { kind: "gap", floor: item.floor, head: item.head };
      continue;
    }
    const change = await changeOf(host, uiRevision, item as BusEvent);
    if (change !== null) {
      yield change;
    }
  }
}

export async function publishHostEvent(host: { readonly tenant: string; bus(): Promise<Bus> }, type: NewEvent["type"], subject: string | null, data: Record<string, unknown>): Promise<void> {
  try {
    await (await host.bus()).publish({ type, source: "host", subject, data: { ...data, tenant: host.tenant } });
  } catch {
  }
}
