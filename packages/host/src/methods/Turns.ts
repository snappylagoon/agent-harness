
import type { SessionEnv } from "@agent-harness/sessions/services";
import { RequestAttemptResolution, type SessionTurn } from "@agent-harness/sessions";
import {
  RESERVED_CLIENT_METADATA,
  TRUSTED_WAKE_METADATA,
  SessionRefused,
  answerTurn,
  beginQueueEdit,
  cancelQueueEdit,
  commitQueueEdit,
  drainQueue,
  moveQueued,
  promoteRequest,
  editMessageFeedback,
  editTurnFeedback,
  followTurn,
  getFeedback,
  getTurn,
  getToolResults,
  listTurnMessages,
  type ListTurnMessagesInput,
  listQueue,
  listTurns,
  rateMessage,
  rateTurn,
  removeMessageFeedback,
  removeTurnFeedback,
  requestCancel,
  resolveSteerDelivery,
  sendMessage,
  steerMessage,
  withdrawRequest,
} from "@agent-harness/sessions/services";
import type {
  AnswerTurnInput,
  AnswerTurnOutput,
  BeginQueueEditInput,
  BeginQueueEditOutput,
  CancelQueueEditInput,
  CancelQueueEditOutput,
  CommitQueueEditInput,
  CommitQueueEditOutput,
  MoveQueuedInput,
  MoveQueuedOutput,
  PromoteRequestInput,
  PromoteRequestOutput,
  EditMessageFeedbackInput,
  EditMessageFeedbackOutput,
  EditTurnFeedbackInput,
  EditTurnFeedbackOutput,
  FeedLine,
  FollowTurnInput,
  GetFeedbackInput,
  GetFeedbackOutput,
  ListQueueInput,
  ListQueueOutput,
  ListTurnsInput,
  ListTurnsOutput,
  RateMessageInput,
  RateMessageOutput,
  RateTurnInput,
  RateTurnOutput,
  RemoveMessageFeedbackInput,
  RemoveMessageFeedbackOutput,
  RemoveTurnFeedbackInput,
  RemoveTurnFeedbackOutput,
  RequestCancelInput,
  RequestCancelOutput,
  ResolveSteerDeliveryInput,
  ResolveSteerDeliveryOutput,
  SendMessageInput,
  SendMessageOutput,
  SteerInput,
  TranscriptTurn,
  GetTurnInput,
  GetToolResultsInput,
  ToolResultItem,
  WithdrawRequestInput,
  WithdrawRequestOutput,
} from "@agent-harness/sessions/services";

export type TurnMethodsHost = {
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, overrides?: Partial<SessionEnv>, label?: string): Promise<T>;
  withReadEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, label?: string): Promise<T>;
  runDetached(turnId: string): void;
  streamEnv(): Promise<{ readonly env: SessionEnv; release(): Promise<void> }>;
  readonly closing: AbortSignal;
};

export function coded(error: unknown): unknown {
  if (error instanceof Error && error.name === "ZodError") {
    return new SessionRefused("invalid_input", error.message, { issues: (error as Error & { issues?: unknown }).issues ?? null });
  }
  return error;
}

export async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw coded(error);
  }
}


export type HostStartTurnInput = Omit<SendMessageInput, "agent" | "origin">;

function rejectClientTrust(input: { readonly metadata?: Readonly<Record<string, string>>; readonly origin?: unknown }): void {
  for (const key of [TRUSTED_WAKE_METADATA, ...RESERVED_CLIENT_METADATA]) {
    if (input.metadata !== undefined && key in input.metadata) {
      throw new SessionRefused("invalid_input", `the metadata key '${key}' is the host's own`);
    }
  }
  if (input.origin !== undefined && input.origin !== null) {
    throw new SessionRefused("invalid_input", "the request origin is the host's own");
  }
}

export async function startTurn(host: TurnMethodsHost, input: HostStartTurnInput): Promise<SendMessageOutput> {
  rejectClientTrust(input);
  return await startTurnTrusted(host, input);
}

export async function startTurnTrusted(host: TurnMethodsHost, input: HostStartTurnInput): Promise<SendMessageOutput> {
  const out = await guarded(() => host.withEnv((env) => sendMessage(env, input)));
  runIfPending(host, out);
  return out;
}

export type HostSteerInput = Omit<SteerInput, "agent" | "origin">;

export async function steer(host: TurnMethodsHost, input: HostSteerInput): Promise<SendMessageOutput> {
  rejectClientTrust(input);
  const out = await guarded(() => host.withEnv((env) => steerMessage(env, input)));
  runIfPending(host, out);
  return out;
}

function runIfPending(host: TurnMethodsHost, out: SendMessageOutput): void {
  if (out.turn?.state === "pending") {
    host.runDetached(out.turn.id);
  }
}

export type HostCancelInput = Omit<RequestCancelInput, "by" | "actor">;

export async function cancelTurn(host: TurnMethodsHost, input: HostCancelInput): Promise<RequestCancelOutput> {
  const { out, next } = await guarded(() =>
    host.withEnv(async (env) => {
      const out = await requestCancel(env, { ...input, by: "user" });
      return { out, next: await pendingTurnOf(env, input.sessionId) };
    }),
  );
  if (next !== null) {
    host.runDetached(next);
  }
  return out;
}

export async function withdraw(host: TurnMethodsHost, input: WithdrawRequestInput): Promise<WithdrawRequestOutput> {
  return await guarded(() => host.withEnv((env) => withdrawRequest(env, input), {}, "turns.queue.withdraw"));
}

export async function promote(host: TurnMethodsHost, input: PromoteRequestInput): Promise<PromoteRequestOutput> {
  return await guarded(() => host.withEnv((env) => promoteRequest(env, input)));
}

export async function move(host: TurnMethodsHost, input: MoveQueuedInput): Promise<MoveQueuedOutput> {
  return await guarded(() => host.withEnv((env) => moveQueued(env, input)));
}

export async function beginEdit(host: TurnMethodsHost, input: BeginQueueEditInput): Promise<BeginQueueEditOutput> {
  return await guarded(() => host.withEnv((env) => beginQueueEdit(env, input)));
}

export async function commitEdit(host: TurnMethodsHost, input: CommitQueueEditInput): Promise<CommitQueueEditOutput> {
  const out = await guarded(() => host.withEnv((env) => commitQueueEdit(env, input)));
  if (out.turn?.state === "pending") {
    host.runDetached(out.turn.id);
  }
  return out;
}

export async function cancelEdit(host: TurnMethodsHost, input: CancelQueueEditInput): Promise<CancelQueueEditOutput> {
  const out = await guarded(() => host.withEnv((env) => cancelQueueEdit(env, input)));
  if (out.turn?.state === "pending") {
    host.runDetached(out.turn.id);
  }
  return out;
}

export type HostResolveSteerDeliveryInput = ResolveSteerDeliveryInput;

export type HostResolveSteerDeliveryOutput = ResolveSteerDeliveryOutput & {
  readonly turn: SessionTurn | null;
};

export async function resolveDelivery(host: TurnMethodsHost, input: HostResolveSteerDeliveryInput): Promise<HostResolveSteerDeliveryOutput> {
  const out = await guarded(() =>
    host.withEnv(async (env) => {
      const resolved = await resolveSteerDelivery(env, input);
      let turn: SessionTurn | null = null;
      if (resolved.resolution === RequestAttemptResolution.Resent && resolved.replacement !== null) {
        const session = await env.uow.sessions.get(input.sessionId);
        if (session !== null) {
          turn = await drainQueue(env, session);
        }
      }
      return { ...resolved, turn };
    }),
  );
  if (out.turn?.state === "pending") {
    host.runDetached(out.turn.id);
  }
  return out;
}

async function pendingTurnOf(env: SessionEnv, sessionId: string): Promise<string | null> {
  const current = await env.uow.turns.current(sessionId);
  return current !== null && current.state === "pending" ? current.id : null;
}

export type HostAnswerTurnInput = AnswerTurnInput;

export async function answer(host: TurnMethodsHost, input: HostAnswerTurnInput): Promise<AnswerTurnOutput> {
  const out = await guarded(() => host.withEnv((env) => answerTurn(env, input)));
  if (!out.held) {
    host.runDetached(input.turnId);
  }
  return out;
}


export async function turns(host: TurnMethodsHost, input: ListTurnsInput): Promise<ListTurnsOutput> {
  return await guarded(() => host.withReadEnv((env) => listTurns(env, input), "turns.list"));
}

export async function turnMessages(host: TurnMethodsHost, input: ListTurnMessagesInput): Promise<TranscriptTurn> {
  return await guarded(() => host.withReadEnv((env) => listTurnMessages(env, input), "turns.messages.list"));
}

export async function toolResults(host: TurnMethodsHost, input: GetToolResultsInput): Promise<readonly ToolResultItem[]> {
  return await guarded(() => host.withReadEnv((env) => getToolResults(env, input), "turns.tool_results"));
}

export async function turn(host: TurnMethodsHost, input: GetTurnInput): Promise<TranscriptTurn> {
  return await guarded(() => host.withReadEnv((env) => getTurn(env, input), "turns.get"));
}

export async function queue(host: TurnMethodsHost, input: ListQueueInput): Promise<ListQueueOutput> {
  return await guarded(() => host.withReadEnv((env) => listQueue(env, input), "turns.queue.list"));
}

export type HostFollowTurnInput = Omit<FollowTurnInput, "signal" | "pollSeconds">;

export async function* follow(host: TurnMethodsHost, input: HostFollowTurnInput): AsyncGenerator<FeedLine, void, undefined> {
  const { env, release } = await host.streamEnv();
  try {
    yield* followTurn(env, { ...input, signal: host.closing });
  } catch (error) {
    throw coded(error);
  } finally {
    await release();
  }
}

