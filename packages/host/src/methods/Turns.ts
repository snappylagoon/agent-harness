/**
 * The host's turn methods (docs/specs/PROTOCOL_CATALOGUE.md, 4.3 and 5): start a turn without holding the caller, follow it,
 * cancel it, steer it, answer what it asks, read it and its queue, and rate it. Each is a function over `TurnMethodsHost`, the
 * few things only the host owns (units of work, the detached runs, the closing signal); `Host.ts` delegates to them in one line.
 *
 * - **Detached runs.** A method that leaves a turn `pending` (`startTurn`, `steer`, `answerTurn` of a waiting turn, a cancel or a
 *   withdrawal whose queue made the next turn) hands it to `host.runDetached`: `executeTurn` in a unit of its own, whose end
 *   may make the next pending turn, which is run in turn. The request is answered at once; the turn runs in the host.
 * - **Errors.** The services refuse with `SessionError`s (a `code`); what is plain is made coded here (`coded`).
 */

import type { SessionEnv } from "@agent-harness/sessions/services";
import {
  TRUSTED_WAKE_METADATA,
  SessionRefused,
  answerTurn,
  beginQueueEdit,
  cancelQueueEdit,
  commitQueueEdit,
  promoteRequest,
  editMessageFeedback,
  editTurnFeedback,
  followTurn,
  getFeedback,
  getTurn,
  listQueue,
  listTurns,
  rateMessage,
  rateTurn,
  removeMessageFeedback,
  removeTurnFeedback,
  requestCancel,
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
  SendMessageInput,
  SendMessageOutput,
  SteerInput,
  TranscriptTurn,
  GetTurnInput,
  WithdrawRequestInput,
  WithdrawRequestOutput,
} from "@agent-harness/sessions/services";

/** What the turn methods need of the host. */
export type TurnMethodsHost = {
  /** Open a unit, run `work`, commit (roll back on a throw), release: `IHost.withEnv`. */
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
  /** Run the `pending` turn `turnId` now, and the ones its end makes, without holding the caller. Never throws. */
  runDetached(turnId: string): void;
  /** An env over a unit that lives as long as a stream does, and the call that ends it. */
  streamEnv(): Promise<{ readonly env: SessionEnv; release(): Promise<void> }>;
  /** Aborted when the host is disposed: every follow ends. */
  readonly closing: AbortSignal;
};

/** A plain failure of an input check (zod's) as the coded refusal a client switches on. */
export function coded(error: unknown): unknown {
  if (error instanceof Error && error.name === "ZodError") {
    return new SessionRefused("invalid_input", error.message, { issues: (error as Error & { issues?: unknown }).issues ?? null });
  }
  return error;
}

/** `work`, with what it throws made coded. */
export async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw coded(error);
  }
}

// --- starting, steering, cancelling

/** `turns.start`: what a client says is stored, queued or made a turn; a `pending` turn is run in the host. `agent` is not taken (a client's own agent spec is not exposed). */
export type HostStartTurnInput = Omit<SendMessageInput, "agent">;

export async function startTurn(host: TurnMethodsHost, input: HostStartTurnInput): Promise<SendMessageOutput> {
  // only the host sets the metadata of an unattended wake (docs/PLUGIN_DATA.md, "Reactions"): a client may not make a run autonomous
  if (input.metadata !== undefined && TRUSTED_WAKE_METADATA in input.metadata) {
    throw new SessionRefused("invalid_input", `the metadata key '${TRUSTED_WAKE_METADATA}' is the host's own`);
  }
  return await startTurnTrusted(host, input);
}

/** The start of a turn by the host itself (a reaction wake): it may carry `TRUSTED_WAKE_METADATA`. Never reachable from a client. */
export async function startTurnTrusted(host: TurnMethodsHost, input: HostStartTurnInput): Promise<SendMessageOutput> {
  const out = await guarded(() => host.withEnv((env) => sendMessage(env, input)));
  runIfPending(host, out);
  return out;
}

/** `turns.steer`: `inject` or `redirect` the turn in flight; with none running it is the next message (or refused, `whenIdle: "refuse"`). */
export type HostSteerInput = Omit<SteerInput, "agent">;

export async function steer(host: TurnMethodsHost, input: HostSteerInput): Promise<SendMessageOutput> {
  if (input.metadata !== undefined && TRUSTED_WAKE_METADATA in input.metadata) {
    throw new SessionRefused("invalid_input", `the metadata key '${TRUSTED_WAKE_METADATA}' is the host's own`);
  }
  const out = await guarded(() => host.withEnv((env) => steerMessage(env, input)));
  runIfPending(host, out);
  return out;
}

function runIfPending(host: TurnMethodsHost, out: SendMessageOutput): void {
  if (out.turn?.state === "pending") {
    host.runDetached(out.turn.id);
  }
}

/** The service's `by` and `actor` are the server's (the authenticated `caller` asked), never a param: the actor is derived from `caller` in the service. */
export type HostCancelInput = Omit<RequestCancelInput, "by" | "actor">;

/** `turns.cancel`: committed here; a queue that makes the next turn of the end of the canceled one has it run. */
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

/** `turns.queue.withdraw`: committed here. */
export async function withdraw(host: TurnMethodsHost, input: WithdrawRequestInput): Promise<WithdrawRequestOutput> {
  return await guarded(() => host.withEnv((env) => withdrawRequest(env, input)));
}

/** `turns.queue.promote`: one atomic step, committed here. */
export async function promote(host: TurnMethodsHost, input: PromoteRequestInput): Promise<PromoteRequestOutput> {
  return await guarded(() => host.withEnv((env) => promoteRequest(env, input)));
}

/** `turns.queue.edit.begin`: takes or renews the edit lease; committed here. */
export async function beginEdit(host: TurnMethodsHost, input: BeginQueueEditInput): Promise<BeginQueueEditOutput> {
  return await guarded(() => host.withEnv((env) => beginQueueEdit(env, input)));
}

/** `turns.queue.edit.commit`: the text is replaced and the lease released; a queue that drains because of it has its turn run. */
export async function commitEdit(host: TurnMethodsHost, input: CommitQueueEditInput): Promise<CommitQueueEditOutput> {
  const out = await guarded(() => host.withEnv((env) => commitQueueEdit(env, input)));
  if (out.turn?.state === "pending") {
    host.runDetached(out.turn.id);
  }
  return out;
}

/** `turns.queue.edit.cancel`: the lease is released; a queue that drains because of it has its turn run. */
export async function cancelEdit(host: TurnMethodsHost, input: CancelQueueEditInput): Promise<CancelQueueEditOutput> {
  const out = await guarded(() => host.withEnv((env) => cancelQueueEdit(env, input)));
  if (out.turn?.state === "pending") {
    host.runDetached(out.turn.id);
  }
  return out;
}

async function pendingTurnOf(env: SessionEnv, sessionId: string): Promise<string | null> {
  const current = await env.uow.turns.current(sessionId);
  return current !== null && current.state === "pending" ? current.id : null;
}

/** `turns.answer`: an answer to an ask of the turn itself. `held: false`: the waiting turn is `pending` now, and run in the host. */
export type HostAnswerTurnInput = AnswerTurnInput;

export async function answer(host: TurnMethodsHost, input: HostAnswerTurnInput): Promise<AnswerTurnOutput> {
  const out = await guarded(() => host.withEnv((env) => answerTurn(env, input)));
  if (!out.held) {
    host.runDetached(input.turnId);
  }
  return out;
}

// --- reading

export async function turns(host: TurnMethodsHost, input: ListTurnsInput): Promise<ListTurnsOutput> {
  return await guarded(() => host.withEnv((env) => listTurns(env, input)));
}

export async function turn(host: TurnMethodsHost, input: GetTurnInput): Promise<TranscriptTurn> {
  return await guarded(() => host.withEnv((env) => getTurn(env, input)));
}

export async function queue(host: TurnMethodsHost, input: ListQueueInput): Promise<ListQueueOutput> {
  return await guarded(() => host.withEnv((env) => listQueue(env, input)));
}

/** The host owns the signal (it ends with the host) and the poll interval: a caller stops by returning from the iterator. */
export type HostFollowTurnInput = Omit<FollowTurnInput, "signal" | "pollSeconds">;

/**
 * `turns.follow`: the turn's lines once each and in order, from after `afterSeq`, ending with `feed.end`. It holds a unit only
 * while the service reads (the service commits before it waits), and none once the iterator is done or returned.
 */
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

