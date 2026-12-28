
import type { AiCaller } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import type { SessionSummary } from "../records";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

export type GetSessionSummaryInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
};

export type GetSessionSummaryOutput = {
  readonly summary: SessionSummary | null;
};

export async function getSessionSummary(env: SessionEnv, input: GetSessionSummaryInput): Promise<GetSessionSummaryOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  return { summary: await env.uow.summaries.latest(session.id, timeline.id) };
}

export type ListSessionSummariesInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
};

export type ListSessionSummariesOutput = {
  readonly items: readonly SessionSummary[];
};

export async function listSessionSummaries(
  env: SessionEnv,
  input: ListSessionSummariesInput,
): Promise<ListSessionSummariesOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  return { items: await env.uow.summaries.revisions(session.id, timeline.id) };
}
