
import {
  type AiAnswer,
  AiAnswerOutcome,
  AiAnswerSchema,
  type AiApprovalAsk,
  type AiApprovalDuration,
  AiAskUnanswered,
  type AiCaller,
  type AiQuestionAsk,
  type AiReplyInput,
} from "@agent-harness/core";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { requireCleanDecline } from "./SessionAnswers";
import {
  type Session,
  type SessionApprovalAsk,
  SessionApprovalState,
  newSessionApprovalAsk,
  sessionTurnStateTerminal,
} from "../records";
import { type SessionEnv, loadSession } from "./Support";

const MAX_DEPTH = 64;

const CLOSE_ATTEMPTS = 50;
const CLOSE_WAIT_MS = 10;

const WAITING = new Map<string, (answer: AiAnswer | AiAskUnanswered) => void>();

const ESCALATING = new WeakSet<AiApprover>();

export function isEscalating(approver: AiApprover | null): boolean {
  return approver !== null && ESCALATING.has(approver);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withUnit<T>(env: SessionEnv, work: (env: SessionEnv) => Promise<T>): Promise<T> {
  if (env.openUnit === null) {
    return await work(env);
  }
  const unit = env.openUnit();
  try {
    return await work({ ...env, uow: unit });
  } finally {
    await unit[Symbol.asyncDispose]();
  }
}

function refusal(askId: string, reason: string, at: Date): AiAnswer {
  return AiAnswerSchema.parse({ askId, by: "system", at, outcome: "declined", approved: null, reason, duration: null, replies: [] });
}

export async function chainOf(env: SessionEnv, sessionId: string): Promise<string[]> {
  const chain: string[] = [];
  let current: string | null = sessionId;
  for (let depth = 0; current !== null && depth < MAX_DEPTH; depth += 1) {
    chain.unshift(current);
    const found: Session | null = await env.uow.sessions.get(current);
    current = found === null ? null : found.parentSessionId;
  }
  return chain;
}

function subjectOf(ask: AiApprovalAsk | AiQuestionAsk): { readonly tool: string; readonly input: Record<string, unknown> } {
  if (ask.kind === "question") {
    return { tool: "question", input: { questions: jsonCopy(ask.questions) } };
  }
  const context = ask.context;
  const tool =
    typeof context["tool"] === "string"
      ? context["tool"]
      : typeof context["capability"] === "string"
        ? context["capability"]
        : ask.subject.summary || ask.subject.kind;
  const input = context["input"];
  const given = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : jsonCopy(context);
  return { tool, input: jsonCopy(given) };
}

function timeoutSecondsOf(record: SessionApprovalAsk, now: Date): number {
  const endedAt = record.answeredAt ?? record.expiresAt ?? now;
  return Math.max(0, Math.round((endedAt.getTime() - record.createdAt.getTime()) / 1000));
}

function settledOf(record: SessionApprovalAsk, now: Date): AiAnswer | AiAskUnanswered {
  if (record.state === SessionApprovalState.Answered && record.answer !== null) {
    return AiAnswerSchema.parse(record.answer);
  }
  if (record.state === SessionApprovalState.Expired) {
    return new AiAskUnanswered(timeoutSecondsOf(record, now));
  }
  return refusal(record.askId, "the run that asked ended first", record.answeredAt ?? now);
}

export type EscalationTarget = { readonly chain: readonly string[]; readonly turnId: string };

export type EscalatingApproverOptions = {
  readonly callerId?: string | null;
  readonly timeoutSeconds?: number | null;
  readonly askTimeoutSeconds?: number | null;
};

type Raced = { readonly kind: "answer"; readonly answer: AiAnswer | AiAskUnanswered } | { readonly kind: "closed" } | { readonly kind: "tick" };

export class EscalatingApprover {
  readonly approver: AiApprover;

  private target: EscalationTarget | null = null;

  private readonly closing = new AbortController();

  constructor(
    private readonly env: SessionEnv,
    private readonly options: EscalatingApproverOptions = {},
  ) {
    this.approver = async (ask) => await this.respond(ask);
    ESCALATING.add(this.approver);
  }

  bind(target: EscalationTarget): void {
    this.target = target;
  }

  close(): void {
    this.closing.abort();
  }

  async respond(ask: AiApprovalAsk | AiQuestionAsk): Promise<AiAnswer> {
    const target = this.target;
    if (target === null || target.chain.length === 0) {
      throw new SessionRefused("escalation_unbound", "the escalating approver has no session to raise asks from");
    }
    const env = this.env;
    const now = env.clock.now();
    const seconds = ask.kind === "question" ? (this.options.askTimeoutSeconds ?? this.options.timeoutSeconds ?? null) : (this.options.timeoutSeconds ?? null);
    const subject = subjectOf(ask);
    const record = newSessionApprovalAsk({
      askId: ask.id,
      rootSessionId: target.chain[0]!,
      raisedSessionId: target.chain[target.chain.length - 1]!,
      raisedTurnId: target.turnId,
      path: [...target.chain],
      tool: subject.tool,
      toolInput: subject.input,
      title: ask.title,
      description: ask.description,
      callerId: this.options.callerId ?? null,
      createdAt: now,
      expiresAt: seconds === null ? null : new Date(now.getTime() + seconds * 1000),
    });
    const pushed = new Promise<Raced>((resolve) => {
      WAITING.set(record.id, (answer) => resolve({ kind: "answer", answer }));
    });
    const closed = new Promise<Raced>((resolve) => {
      if (this.closing.signal.aborted) {
        resolve({ kind: "closed" });
      } else {
        this.closing.signal.addEventListener("abort", () => resolve({ kind: "closed" }), { once: true });
      }
    });
    try {
      await withUnit(env, async (own) => {
        await own.uow.approvalAsks.add(record);
        await own.uow.commit();
      });
      const pollMs = Math.max(5, env.cancelPollSeconds * 1000);
      for (;;) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tick = new Promise<Raced>((resolve) => {
          timer = setTimeout(() => resolve({ kind: "tick" }), pollMs);
        });
        const raced = await Promise.race([pushed, closed, tick]);
        clearTimeout(timer);
        if (raced.kind === "answer") {
          if (raced.answer instanceof AiAskUnanswered) {
            throw raced.answer;
          }
          return raced.answer;
        }
        if (raced.kind === "closed") {
          await this.cancel(record);
          return refusal(record.askId, "the run that asked ended first", env.clock.now());
        }
        const settled = await this.look(record);
        if (settled !== null) {
          if (settled instanceof AiAskUnanswered) {
            throw settled;
          }
          return settled;
        }
      }
    } finally {
      if (WAITING.has(record.id)) {
        WAITING.delete(record.id);
      }
    }
  }

  private async look(record: SessionApprovalAsk): Promise<AiAnswer | AiAskUnanswered | null> {
    try {
      const now = this.env.clock.now();
      return await withUnit(this.env, async (own) => {
        let stored = await own.uow.approvalAsks.get(record.id);
        if (stored !== null && stored.state === SessionApprovalState.Pending && stored.expiresAt !== null && stored.expiresAt <= now) {
          if (await own.uow.approvalAsks.close(record.id, { state: SessionApprovalState.Expired, at: now })) {
            await own.uow.commit();
            stored = await own.uow.approvalAsks.get(record.id);
          }
        }
        await own.uow.commit();
        return stored === null || stored.state === SessionApprovalState.Pending ? null : settledOf(stored, now);
      });
    } catch (error) {
      console.warn(`approval ${record.id}: the store could not be read: ${describe(error)}`);
      return null;
    }
  }

  private async cancel(record: SessionApprovalAsk): Promise<void> {
    try {
      await withUnit(this.env, async (own) => {
        await own.uow.approvalAsks.close(record.id, { state: SessionApprovalState.Canceled, at: own.clock.now() });
        await own.uow.commit();
      });
    } catch (error) {
      console.warn(`approval ${record.id}: it could not be canceled: ${describe(error)}`);
    }
  }
}

export type PendingApproval = {
  readonly id: string;
  readonly askId: string;
  readonly rootSessionId: string;
  readonly raisedSessionId: string;
  readonly raisedTurnId: string;
  readonly path: readonly string[];
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly title: string;
  readonly description: string;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
};

export function pendingApprovalOf(record: SessionApprovalAsk): PendingApproval {
  return {
    id: record.id,
    askId: record.askId,
    rootSessionId: record.rootSessionId,
    raisedSessionId: record.raisedSessionId,
    raisedTurnId: record.raisedTurnId,
    path: record.path,
    tool: record.tool,
    input: record.toolInput,
    title: record.title,
    description: record.description,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  };
}

export type AskView = PendingApproval & Readonly<Pick<SessionApprovalAsk, "state" | "answer" | "answeredBy" | "answeredAt">>;

export function askOf(record: SessionApprovalAsk): AskView {
  return { ...pendingApprovalOf(record), state: record.state, answer: record.answer, answeredBy: record.answeredBy, answeredAt: record.answeredAt };
}

export type ListPendingApprovalsInput = { readonly caller: AiCaller; readonly sessionId: string };

export async function listPendingApprovals(env: SessionEnv, input: ListPendingApprovalsInput): Promise<readonly PendingApproval[]> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const root = (await chainOf(env, session.id))[0] ?? session.id;
  const asks = await env.uow.approvalAsks.ofRoot(root, { states: [SessionApprovalState.Pending] });
  return asks.filter((ask) => ask.path.includes(session.id)).map(pendingApprovalOf);
}

export type AnswerApprovalInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly askId: string;
  readonly raisedSessionId?: string;
  readonly outcome?: AiAnswerOutcome;
  readonly approved?: boolean | null;
  readonly reason?: string;
  readonly duration?: AiApprovalDuration | null;
  readonly replies?: readonly AiReplyInput[];
};

export type AnswerApprovalOutput = {
  readonly ask: AskView;
  readonly answer: AiAnswer;
};

export async function answerApproval(env: SessionEnv, input: AnswerApprovalInput): Promise<AnswerApprovalOutput> {
  requireCleanDecline(input);
  const uow = env.uow;
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run });
  const root = (await chainOf(env, session.id))[0] ?? session.id;
  const found = (await uow.approvalAsks.ofRoot(root, { askId: input.askId })).filter(
    (ask) => ask.path.includes(session.id) && (input.raisedSessionId === undefined || ask.raisedSessionId === input.raisedSessionId),
  );
  if (found.length === 0) {
    throw new SessionNotFound("ask_not_found", `no ask ${input.askId} below session ${session.id}`);
  }
  const open = found.filter((ask) => ask.state === SessionApprovalState.Pending);
  if (open.length === 0) {
    await uow.commit();
    throw new SessionConflict("not_pending", `ask ${input.askId} is ${found[found.length - 1]!.state}: it asks nobody anything now`);
  }
  if (open.length > 1) {
    throw new SessionConflict("ambiguous_ask", `${open.length} asks below this session carry the id ${input.askId}: name raisedSessionId`);
  }
  const ask = open[0]!;
  if (input.outcome !== AiAnswerOutcome.Declined && ask.tool !== "question" && typeof input.approved !== "boolean") {
    throw new SessionRefused("approval_needs_answer", "an approval is answered yes or no (approved)");
  }
  const now = env.clock.now();
  const answer = AiAnswerSchema.parse({
    askId: ask.askId,
    by: input.caller.id,
    at: now,
    ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    approved: input.approved ?? null,
    reason: input.reason ?? "",
    duration: input.duration ?? null,
    replies: input.replies ?? [],
  });
  let won = false;
  let failure: unknown = null;
  for (let attempt = 0; attempt < CLOSE_ATTEMPTS; attempt += 1) {
    try {
      won = await uow.approvalAsks.close(ask.id, {
        state: SessionApprovalState.Answered,
        answer: answer as unknown as Record<string, unknown>,
        answeredBy: input.caller.id,
        at: now,
      });
      if (won) {
        await uow.commit();
      }
      failure = null;
      break;
    } catch (error) {
      failure = error;
      await uow.rollback();
      const current = await uow.approvalAsks.get(ask.id);
      await uow.commit();
      if (current === null || current.state !== SessionApprovalState.Pending) {
        failure = null;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS));
    }
  }
  if (failure !== null) {
    throw failure;
  }
  if (!won) {
    await uow.commit();
    const current = await uow.approvalAsks.get(ask.id);
    await uow.commit();
    throw new SessionConflict("not_pending", `ask ${input.askId} was answered first${current !== null ? ` (${current.state})` : ""}`);
  }
  const closed = (await uow.approvalAsks.get(ask.id)) ?? ask;
  await uow.commit();
  WAITING.get(ask.id)?.(answer);
  return { ask: askOf(closed), answer };
}

export async function cancelApprovalsOf(env: SessionEnv, raisedSessionId: string): Promise<readonly string[]> {
  const canceled: string[] = [];
  const now = env.clock.now();
  for (const ask of await env.uow.approvalAsks.pendingOf(raisedSessionId)) {
    if (await env.uow.approvalAsks.close(ask.id, { state: SessionApprovalState.Canceled, at: now })) {
      canceled.push(ask.id);
      WAITING.get(ask.id)?.(refusal(ask.askId, "the run that asked ended first", now));
    }
  }
  return canceled;
}

export type ExpireApprovalsInput = {
  readonly now: Date;
  readonly limit?: number;
};

export type ExpireApprovalsOutput = {
  readonly expired: readonly string[];
  readonly canceled: readonly string[];
};

export async function expireApprovals(env: SessionEnv, input: ExpireApprovalsInput): Promise<ExpireApprovalsOutput> {
  const expired: string[] = [];
  const canceled: string[] = [];
  const pending = await env.uow.approvalAsks.pending({ limit: input.limit ?? 1000 });
  await env.uow.commit();
  for (const ask of pending) {
    if (ask.expiresAt !== null && ask.expiresAt <= input.now) {
      if (await env.uow.approvalAsks.close(ask.id, { state: SessionApprovalState.Expired, at: input.now })) {
        await env.uow.commit();
        expired.push(ask.id);
        WAITING.get(ask.id)?.(new AiAskUnanswered(timeoutSecondsOf(ask, input.now)));
      }
      continue;
    }
    const turn = await env.uow.turns.get(ask.raisedTurnId);
    if (turn === null || sessionTurnStateTerminal(turn.state)) {
      if (await env.uow.approvalAsks.close(ask.id, { state: SessionApprovalState.Canceled, at: input.now })) {
        await env.uow.commit();
        canceled.push(ask.id);
        WAITING.get(ask.id)?.(refusal(ask.askId, "the run that asked ended first", input.now));
      }
    }
  }
  await env.uow.commit();
  return { expired, canceled };
}
