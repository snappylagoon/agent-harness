import { agentSessionStateOf } from "./AgentSessionState";
import type { AgentSessionState } from "./AgentSessionState";
import { RequestOriginKind, requestOriginOf, SessionState, sessionTurnStateTerminal } from "./records";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";

export async function runningChildren(uow: ISessionUnitOfWork, parentId: string) {
  const children = await uow.sessions.childrenOf(parentId);
  const running = [];
  for (const child of children) {
    if (child.state !== SessionState.Active && child.state !== SessionState.Suspended) continue;
    const turn = await uow.turns.current(child.id);
    if (turn === null || sessionTurnStateTerminal(turn.state)) continue;
    running.push({ session_id: child.id, agent: child.agentRef, turn_id: turn.id, state: turn.state });
  }
  return running;
}

export type ChildLine = {
  readonly sessionId: string;
  readonly agent: string;
  readonly state: AgentSessionState;
  readonly startedAt: Date | null;
  readonly jobId?: string;
  readonly queuedMessages?: number;
};

const jobIdOf = (id: string | undefined): { readonly jobId?: string } => (id === undefined ? {} : { jobId: id });

export async function listRunningChildren(uow: ISessionUnitOfWork, parentId: string): Promise<readonly ChildLine[]> {
  const jobs = await uow.jobs.listBySession(parentId);
  const queuedByChild = new Map<string, number>();
  for (const request of await uow.requests.queued(parentId)) {
    const origin = requestOriginOf(request.options);
    if (origin?.sessionId === undefined ||
        (origin.kind !== RequestOriginKind.AssignmentResult && origin.kind !== RequestOriginKind.AssignmentQuestion)) continue;
    queuedByChild.set(origin.sessionId, (queuedByChild.get(origin.sessionId) ?? 0) + 1);
  }
  const lines: ChildLine[] = [];
  for (const child of await uow.sessions.childrenOf(parentId)) {
    const queuedMessages = queuedByChild.get(child.id) ?? 0;
    const turn = await uow.turns.current(child.id);
    const working = (child.state === SessionState.Active || child.state === SessionState.Suspended) &&
      turn !== null && !sessionTurnStateTerminal(turn.state);
    if (!working && queuedMessages === 0) continue;
    const lastTurn = working || child.activeTimelineId === null
      ? null
      : (await uow.turns.tailOfTimeline(child.activeTimelineId, 1))[0] ?? null;
    lines.push({
      sessionId: child.id,
      agent: child.agentRef,
      state: agentSessionStateOf({ currentTurn: working ? turn : null, lastTurn, job: null }),
      startedAt: turn?.startedAt ?? lastTurn?.startedAt ?? child.createdAt,
      ...(queuedMessages === 0 ? {} : { queuedMessages }),
      ...jobIdOf(jobs.find((job) => job.childSessionId === child.id)?.id),
    });
  }
  return lines;
}

export function agoText(from: Date | null, now: Date): string {
  if (from === null) return "start time unknown";
  const seconds = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 1000));
  if (seconds < 60) return "started just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `started ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `started ${hours}h ago` : `started ${Math.floor(hours / 24)}d ago`;
}

export function childListText(lines: readonly ChildLine[], now: Date): string {
  if (lines.length === 0) return "Sub-agents (0): none running or with queued messages.";
  const rows = lines.map((line) => `  ${line.sessionId}  ·  ${line.agent}  ·  ${line.state}  ·  ${agoText(line.startedAt, now)}${line.jobId === undefined ? "" : `  ·  job ${line.jobId}`}${line.queuedMessages === undefined ? "" : `  ·  ${line.queuedMessages} queued message${line.queuedMessages === 1 ? "" : "s"}`}`);
  return [`Sub-agents (${lines.length}):`, ...rows].join("\n");
}
