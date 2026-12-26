
import { HostLoop } from "@agent-harness/core";
import type { Session } from "@agent-harness/sessions";
import type { DelegateSession as SubagentSession, SubAgentSession } from "@agent-harness/sessions/services";
import {
  branchFromMessage,
  executeTurn,
  getSession,
  getTranscript,
  listAllSessions,
  listSessionSummaries,
  listSubAgents,
  listDelegates as listSubagentSessions,
  markSeen,
  listTimelines,
  measureSessionContext,
  inspectSession,
  getPromptSnapshot,
  startAnswerAgain,
  updateSession,
} from "@agent-harness/sessions/services";
import type {
  AnswerAgainInput,
  BranchFromMessageInput,
  BranchFromMessageOutput,
  EditInput,
  GetSessionInput,
  GetSessionOutput,
  GetTranscriptInput,
  GetTranscriptOutput,
  ListAllSessionsInput,
  ListSessionSummariesInput,
  ListSessionSummariesOutput,
  ListSessionsOutput,
  ListDelegatesInput as ListSubagentSessionsInput,
  MarkSeenInput,
  MarkSeenOutput,
  ListSubAgentSessionsInput,
  MeasureSessionContextInput,
  InspectSessionInput,
  InspectSessionOutput,
  GetPromptSnapshotInput,
  GetPromptSnapshotOutput,
  MeasureSessionContextOutput,
  ListTimelinesInput,
  ListTimelinesOutput,
  RegenerateInput,
  StartAnswerAgainOutput,
  UpdateSessionInput,
  UpdateSessionOutput,
} from "@agent-harness/sessions/services";
import type { MethodsContext } from "./Context";

export type HostStartRegenerateInput = RegenerateInput;
export type HostStartEditInput = EditInput;
export type HostStartAnswerAgainOutput = StartAnswerAgainOutput;

export async function getSessionOf(ctx: MethodsContext, input: GetSessionInput): Promise<GetSessionOutput> {
  return await ctx.withReadEnv((env) => getSession(env, input));
}

export async function listSessionsOf(ctx: MethodsContext, input: ListAllSessionsInput): Promise<ListSessionsOutput> {
  return await ctx.withReadEnv((env) => listAllSessions(env, input));
}

export async function updateSessionOf(ctx: MethodsContext, input: UpdateSessionInput): Promise<UpdateSessionOutput> {
  return await ctx.withEnv((env) => updateSession(env, input));
}

export async function branchFromMessageOf(ctx: MethodsContext, input: BranchFromMessageInput): Promise<BranchFromMessageOutput> {
  return await ctx.withEnv((env) => branchFromMessage(env, input));
}

export async function listTimelinesOf(ctx: MethodsContext, input: ListTimelinesInput): Promise<ListTimelinesOutput> {
  return await ctx.withReadEnv((env) => listTimelines(env, input));
}

export async function measureContextOf(ctx: MethodsContext, input: MeasureSessionContextInput): Promise<MeasureSessionContextOutput> {
  return await ctx.withReadEnv((env) => measureSessionContext(env, input), "sessions.context.measure");
}

export async function listSubAgentSessionsOf(ctx: MethodsContext, input: ListSubAgentSessionsInput): Promise<SubAgentSession[]> {
  return [...(await ctx.withReadEnv((env) => listSubAgents(env, input)))];
}

export async function listSubagentSessionsOf(ctx: MethodsContext, input: ListSubagentSessionsInput): Promise<SubagentSession[]> {
  return [...(await ctx.withReadEnv((env) => listSubagentSessions(env, input)))];
}

export const listDelegateSessionsOf = listSubagentSessionsOf;

export async function markSessionSeenOf(ctx: MethodsContext, input: MarkSeenInput): Promise<MarkSeenOutput> {
  return await ctx.withEnv((env) => markSeen(env, input));
}

export async function listSummariesOf(ctx: MethodsContext, input: ListSessionSummariesInput): Promise<ListSessionSummariesOutput> {
  return await ctx.withReadEnv((env) => listSessionSummaries(env, input));
}

export async function getTranscriptOf(ctx: MethodsContext, input: GetTranscriptInput): Promise<GetTranscriptOutput> {
  return await ctx.withReadEnv((env) => getTranscript(env, input));
}

async function startAgain(ctx: MethodsContext, input: AnswerAgainInput): Promise<HostStartAnswerAgainOutput> {
  const started = await ctx.withEnv((env) => startAnswerAgain(env, input));
  const turnId = started.turn.id;
  if (started.replayed) {
    return started;
  }
  ctx.detach(HostLoop.DetachedTurn, async () => {
    try {
      await ctx.withEnv((env) => executeTurn(env, { turnId, worker: ctx.worker }));
    } catch (error) {
      if ((error as { readonly code?: unknown }).code !== "turn_not_pending") {
        throw error;
      }
    }
  });
  return started;
}

export async function startRegenerateOf(ctx: MethodsContext, input: HostStartRegenerateInput): Promise<HostStartAnswerAgainOutput> {
  return await startAgain(ctx, input);
}

export async function startEditOf(ctx: MethodsContext, input: HostStartEditInput): Promise<HostStartAnswerAgainOutput> {
  return await startAgain(ctx, input);
}

export async function inspectSessionOf(ctx: MethodsContext, input: InspectSessionInput): Promise<InspectSessionOutput> {
  return await ctx.withReadEnv((env) => inspectSession(env, input));
}

export async function getPromptSnapshotOf(ctx: MethodsContext, input: GetPromptSnapshotInput): Promise<GetPromptSnapshotOutput> {
  return await ctx.withReadEnv((env) => getPromptSnapshot(env, input));
}
