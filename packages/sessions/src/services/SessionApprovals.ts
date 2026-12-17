/**
 * Approvals that move up the chain of parent sessions (docs/JOBS_AND_SUBAGENT_SESSIONS.md, section 2).
 *
 * A sub-agent's write needs a person. When no run up its chain of parent sessions has an approver of its own (a live function
 * the host gave), the ask is raised at the **origin session** (the root: the session with no parent) as a stored ask
 * (`SessionApprovalAsk`), and answered there, or from any session on the way down to the one that raised it.
 *
 * - `EscalatingApprover` is what such a child run is given (`approveWith`). On each ask it writes the pending record in a
 *   transaction of its own, committed before it waits (so another process sees it), and waits for the answer: an answer given in
 *   this process wakes it at once (`WAITING`, keyed by the record's id), one given in another process is found by polling the
 *   store every `cancelPollSeconds`. It stops when the record is expired or canceled (the answer it returns is a refusal, as
 *   the loop treats any no), or when the run ends (`close`).
 * - `listPendingApprovals` and `answerApproval` are what a person calls, at the root or at any session between. `answerApproval`
 *   closes the record with one conditional update, so two answerers that race get one answer and one conflict, and it commits
 *   before it wakes the waiter.
 * - `cancelApprovalsOf` is called when the asking turn ends; `expireApprovals` is the sweep (`recoverStaleTurns` runs it).
 */

import { type AiAnswer, AiAnswerOutcome, AiAnswerSchema, type AiApprovalAsk, type AiApprovalDuration, type AiQuestionAsk, type AiReply } from "@agent-harness/core/ask/index";
import type { AiCaller } from "@agent-harness/core/Caller";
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

/** The longest a chain of sessions is followed: a loop in the parent links ends the walk. */
const MAX_DEPTH = 64;

/** How often, and how long apart, an answer tries to close its ask when another answerer holds the database. */
const CLOSE_ATTEMPTS = 50;
const CLOSE_WAIT_MS = 10;

/** The waiters of this process, by the id of the record they wait on: what an answer given here reaches at once. */
const WAITING = new Map<string, (answer: AiAnswer) => void>();

/** The approvers this module made, so a host can tell an escalating one from an explicit one. */
const ESCALATING = new WeakSet<AiApprover>();

/** Whether `approver` is an `EscalatingApprover`'s (not a host's own): it is never lent on to a grandchild. */
export function isEscalating(approver: AiApprover | null): boolean {
  return approver !== null && ESCALATING.has(approver);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `work` with a unit of work of its own when the environment can open one, else the env's (committing through it). */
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

/** The answer a closed-without-answer ask gives the run: a no, by the system, with the reason. */
function refusal(askId: string, reason: string, at: Date): AiAnswer {
  return AiAnswerSchema.parse({ askId, by: "system", at, outcome: "declined", approved: null, reason, duration: null, replies: [] });
}

/** The session ids from the root down to `sessionId`, following the parent links. */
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

/** The tool and the exact input an ask is about, as the stored record keeps them. */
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

/** What a record that left `pending` says to the run waiting on it. */
function settledOf(record: SessionApprovalAsk, now: Date): AiAnswer {
  if (record.state === SessionApprovalState.Answered && record.answer !== null) {
    return AiAnswerSchema.parse(record.answer);
  }
  const why = record.state === SessionApprovalState.Expired ? "nobody answered in time" : "the run that asked ended first";
  return refusal(record.askId, why, record.answeredAt ?? now);
}

/** Where a child's asks are raised: its chain of sessions, root first, and the turn that asks. */
export type EscalationTarget = { readonly chain: readonly string[]; readonly turnId: string };

export type EscalatingApproverOptions = {
  /** Who the answer is for (the caller of the turn that asks). */
  readonly callerId?: string | null;
  /** Seconds a person has, from the ask: the record's `expiresAt`. Null waits until the turn ends. */
  readonly timeoutSeconds?: number | null;
};

type Raced = { readonly kind: "answer"; readonly answer: AiAnswer } | { readonly kind: "closed" } | { readonly kind: "tick" };

/** The approver of a sub-agent's run when nobody up its chain has one of their own: its asks go to the origin session. */
export class EscalatingApprover {
  /** The function to give the agent (`approveWith`). */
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

  /** Where the asks are raised from: known once the child's session and turn exist. */
  bind(target: EscalationTarget): void {
    this.target = target;
  }

  /** The run ended: whatever it still waits for is refused, and its records are canceled. */
  close(): void {
    this.closing.abort();
  }

  /** Raise `ask` at the origin session and wait for it to be answered, expired or canceled. */
  async respond(ask: AiApprovalAsk | AiQuestionAsk): Promise<AiAnswer> {
    const target = this.target;
    if (target === null || target.chain.length === 0) {
      throw new SessionRefused("escalation_unbound", "the escalating approver has no session to raise asks from");
    }
    const env = this.env;
    const now = env.clock.now();
    const seconds = this.options.timeoutSeconds ?? null;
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
    // registered before the record is visible: an answer cannot arrive between the two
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
          return raced.answer;
        }
        if (raced.kind === "closed") {
          await this.cancel(record);
          return refusal(record.askId, "the run that asked ended first", env.clock.now());
        }
        const settled = await this.look(record);
        if (settled !== null) {
          return settled;
        }
      }
    } finally {
      if (WAITING.has(record.id)) {
        WAITING.delete(record.id);
      }
    }
  }

  /** The record as the store has it now: an answer for the run once it left `pending`, else null (a lapsed one is expired here). */
  private async look(record: SessionApprovalAsk): Promise<AiAnswer | null> {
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
      // the store is busy or briefly gone: the next look finds it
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

/** What a person sees of an ask waiting for them. */
export type PendingApproval = {
  /** The record's id. */
  readonly id: string;
  /** The agent's ask id: what `answerApproval` takes. */
  readonly askId: string;
  readonly rootSessionId: string;
  /** The session that raised it, and the turn that holds it. */
  readonly raisedSessionId: string;
  readonly raisedTurnId: string;
  /** Session ids, root first, ending with the one that raised it. */
  readonly path: readonly string[];
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly title: string;
  readonly description: string;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
};

/** The ask as a person sees it. */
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

/** An ask in any state, as a person sees it: the pending view plus how it ended (the wire `Ask`). */
export type AskView = PendingApproval & Readonly<Pick<SessionApprovalAsk, "state" | "answer" | "answeredBy" | "answeredAt">>;

/** The stored record as the wire view: the record's `toolInput` is the view's `input`. */
export function askOf(record: SessionApprovalAsk): AskView {
  return { ...pendingApprovalOf(record), state: record.state, answer: record.answer, answeredBy: record.answeredBy, answeredAt: record.answeredAt };
}

export type ListPendingApprovalsInput = { readonly caller: AiCaller; readonly sessionId: string };

/**
 * The pending asks raised in the session or in any session below it, oldest first. The caller needs the right to view the
 * session (a stranger finds nothing, not even that it exists).
 */
export async function listPendingApprovals(env: SessionEnv, input: ListPendingApprovalsInput): Promise<readonly PendingApproval[]> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const root = (await chainOf(env, session.id))[0] ?? session.id;
  const asks = await env.uow.approvalAsks.ofRoot(root, { states: [SessionApprovalState.Pending] });
  return asks.filter((ask) => ask.path.includes(session.id)).map(pendingApprovalOf);
}

export type AnswerApprovalInput = {
  readonly caller: AiCaller;
  /** The origin session, or any session between it and the one that raised the ask. */
  readonly sessionId: string;
  readonly askId: string;
  /** Names the session that raised it, when two asks below `sessionId` carry the same ask id. */
  readonly raisedSessionId?: string;
  /** `declined`: turned down without an answer (no approval, no replies; `reason` may say why). Default `answered`. */
  readonly outcome?: AiAnswerOutcome;
  /** An approval's yes or no. */
  readonly approved?: boolean | null;
  /** Why, or what to do instead: what the model reads with a no. */
  readonly reason?: string;
  readonly duration?: AiApprovalDuration | null;
  /** A question's answers. */
  readonly replies?: readonly AiReply[];
};

export type AnswerApprovalOutput = {
  readonly ask: AskView;
  readonly answer: AiAnswer;
};

/**
 * Answer a pending ask from the origin session or any session on its way. The caller needs the right to run `sessionId`, and
 * none on the child that raised it. The answer is recorded once (the loser of a race gets `not_pending`), and **committed
 * here**, before the waiting run is woken (the run reads the store too).
 *
 * `ask_not_found`: nothing with that ask id below the session. `not_pending`: it was answered, expired or canceled already.
 */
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
      // another answerer holds the database (or closed it first): what the store says once it lets go decides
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

/**
 * The turn that raised its pending asks ended or was cancelled: they become `canceled`, and a run in this process still
 * waiting on one is refused. Returns the ids. Does not commit.
 */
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
  /** Asks looked at by one sweep (1000 when left out). */
  readonly limit?: number;
};

export type ExpireApprovalsOutput = {
  /** The pending asks past their `expiresAt`, now `expired`. */
  readonly expired: readonly string[];
  /** The pending asks whose turn is over (or gone), now `canceled`. */
  readonly canceled: readonly string[];
};

/** The sweep: expire the asks past `expiresAt`, and cancel those of turns that ended. Commits after each ask. */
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
        WAITING.get(ask.id)?.(refusal(ask.askId, "nobody answered in time", input.now));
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
