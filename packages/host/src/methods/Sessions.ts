/**
 * The host's session methods (docs/specs/PROTOCOL_CATALOGUE.md section 5, G2 and G8): one-line wrappers over the services, the
 * caller always an input, plus the two that start a turn.
 *
 * `startRegenerate` and `startEdit` answer a turn's user message again on a new branch without holding the call for the loop:
 * the new turn is written `pending` and committed, then executed in a unit of its own, in the background.
 */

import { HostLoop } from "@agent-harness/core";
import type { Session } from "@agent-harness/sessions";
import type { DelegateSession, SubAgentSession } from "@agent-harness/sessions/services";
import {
  branchFromMessage,
  executeTurn,
  getSession,
  getTranscript,
  listAllSessions,
  listSessionSummaries,
  listSubAgents,
  listDelegates,
  markSeen,
  listTimelines,
  measureSessionContext,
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
  ListDelegatesInput,
  MarkSeenInput,
  MarkSeenOutput,
  ListSubAgentSessionsInput,
  MeasureSessionContextInput,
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
/** `{ session, timeline, turn, branchedFromTurnId }`: the turn was `pending` when this returned; the host is executing it. */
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
  return await ctx.withEnv((env) => measureSessionContext(env, input));
}

export async function listSubAgentSessionsOf(ctx: MethodsContext, input: ListSubAgentSessionsInput): Promise<SubAgentSession[]> {
  return [...(await ctx.withReadEnv((env) => listSubAgents(env, input)))];
}

export async function listDelegateSessionsOf(ctx: MethodsContext, input: ListDelegatesInput): Promise<DelegateSession[]> {
  return [...(await ctx.withReadEnv((env) => listDelegates(env, input)))];
}

export async function markSessionSeenOf(ctx: MethodsContext, input: MarkSeenInput): Promise<MarkSeenOutput> {
  return await ctx.withEnv((env) => markSeen(env, input));
}

export async function listSummariesOf(ctx: MethodsContext, input: ListSessionSummariesInput): Promise<ListSessionSummariesOutput> {
  return await ctx.withReadEnv((env) => listSessionSummaries(env, input));
}

export async function getTranscriptOf(ctx: MethodsContext, input: GetTranscriptInput): Promise<GetTranscriptOutput> {
  return await ctx.withReadEnv((env) => getTranscript(env, input));
}

/** Branch, write the new turn `pending` and commit; then run it in the background. A refusal leaves nothing behind and nothing runs. */
async function startAgain(ctx: MethodsContext, input: AnswerAgainInput): Promise<HostStartAnswerAgainOutput> {
  const started = await ctx.withEnv((env) => startAnswerAgain(env, input));
  const turnId = started.turn.id;
  if (started.replayed) {
    // the client's retry found its branch: it runs (or ran) already
    return started;
  }
  ctx.detach(HostLoop.DetachedTurn, async () => {
    try {
      await ctx.withEnv((env) => executeTurn(env, { turnId, worker: ctx.worker }));
    } catch (error) {
      // a worker loop took it first: the turn runs, there is nothing to report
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
