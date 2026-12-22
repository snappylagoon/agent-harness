import { AgentError, CLIENT_ERROR_CODES, isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { TurnState } from "@agent-harness/protocol";

import { UsageError } from "./Args";
import type { Flags } from "./Args";
import type { Context } from "./Command";
import { FEED, FINAL_STATE, eventOf } from "./Feed";
import type { FeedEvent } from "./Feed";
import { inline } from "./Format";
import type { Io } from "./Io";

export type TurnResult = {
  readonly sessionId: string;
  readonly turnId: string | null;
  readonly state: string | null;
  readonly queued: boolean;
  readonly text: string;
  readonly unanswered: boolean;
  readonly timedOut: boolean;
  readonly detached: boolean;
};

export const APPROVAL_MODES = ["ask", "yes", "no", "fail", "wait"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export function approvalPolicy(flags: Pick<Flags, "string" | "bool">, io: Pick<Io, "interactive">): ApprovalMode {
  const given = flags.string("on-approval");
  if (given !== undefined && !(APPROVAL_MODES as readonly string[]).includes(given)) {
    throw new UsageError(`--on-approval is one of ${APPROVAL_MODES.join(", ")}, got "${given}"`);
  }
  if (flags.bool("yes")) {
    if (given !== undefined && given !== "yes") {
      throw new UsageError(`--yes means --on-approval yes: it conflicts with --on-approval ${given}`);
    }
    return "yes";
  }
  if (given !== undefined) {
    return given as ApprovalMode;
  }
  return io.interactive && !flags.bool("no-input") ? "ask" : "fail";
}

export function parsePairs(items: readonly string[], flagName: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const item of items) {
    const at = item.indexOf("=");
    if (at < 1) {
      throw new UsageError(`--${flagName} takes key=value, got "${item}"`);
    }
    result[item.slice(0, at)] = item.slice(at + 1);
  }
  return result;
}

function typed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function settingsOf(set: readonly string[], model: string | undefined, reasoning: string | undefined): Record<string, unknown> | undefined {
  const root: Record<string, unknown> = {};
  const put = (path: readonly string[], value: unknown): void => {
    let node = root;
    for (const part of path.slice(0, -1)) {
      const next = node[part];
      node = typeof next === "object" && next !== null && !Array.isArray(next) ? (next as Record<string, unknown>) : (node[part] = {}) as Record<string, unknown>;
    }
    node[path[path.length - 1]!] = value;
  };
  for (const [key, value] of Object.entries(parsePairs(set, "set"))) {
    if (key.split(".").some((part) => part === "")) {
      throw new UsageError(`--set key "${key}" has an empty part`);
    }
    put(key.split("."), typed(value));
  }
  if (model !== undefined) {
    put(["generation", "text", "model"], model);
  }
  if (reasoning !== undefined) {
    put(["generation", "text", "reasoning"], reasoning);
  }
  return Object.keys(root).length === 0 ? undefined : root;
}

export type TurnOptions = {
  readonly onApproval: ApprovalMode;
  readonly timeline?: string;
  readonly model?: string;
  readonly reasoning?: string;
  readonly set: readonly string[];
  readonly instructions?: string;
  readonly idempotencyKey?: string;
  readonly metadata: readonly string[];
  readonly detach: boolean;
  readonly timeoutSeconds?: number;
};

export function turnOptionsOf(flags: Flags, io: Pick<Io, "interactive">): TurnOptions {
  const timeoutSeconds = flags.number("timeout");
  if (timeoutSeconds !== undefined && timeoutSeconds <= 0) {
    throw new UsageError("--timeout needs a number of seconds above 0");
  }
  const text = (name: string): { [key: string]: string } => {
    const value = flags.string(name);
    return value === undefined ? {} : { [name]: value };
  };
  const key = flags.string("idempotency-key");
  settingsOf(flags.list("set"), undefined, undefined);
  parsePairs(flags.list("metadata"), "metadata");
  return {
    onApproval: approvalPolicy(flags, io),
    ...(flags.string("timeline") === undefined ? {} : { timeline: flags.string("timeline")! }),
    ...text("model"),
    ...text("reasoning"),
    set: flags.list("set"),
    ...text("instructions"),
    ...(key === undefined ? {} : { idempotencyKey: key }),
    metadata: flags.list("metadata"),
    detach: flags.bool("detach"),
    ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
  };
}

type StartInput = Parameters<AgentClient["turns"]["start"]>[0];

export function startInputOf(sessionId: string, message: string, options: Partial<TurnOptions>): StartInput {
  const settings = settingsOf(options.set ?? [], options.model, options.reasoning);
  const metadata = parsePairs(options.metadata ?? [], "metadata");
  return {
    sessionId,
    message,
    expandMentions: true,
    ...(options.timeline === undefined ? {} : { timelineId: options.timeline }),
    ...(settings === undefined ? {} : { settings }),
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
    ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
  };
}

type Decision = { readonly approved: boolean; readonly duration?: "once" | "turn" | "session"; readonly reason?: string };

const DURATIONS: Readonly<Record<string, "once" | "turn" | "session">> = { y: "once", yes: "once", t: "turn", turn: "turn", s: "session", session: "session" };

export async function askApproval(ctx: Context, title: string, detail: string, yes: boolean): Promise<Decision> {
  if (yes) {
    ctx.note(`approved (--yes): ${title}`);
    return { approved: true, duration: "once" };
  }
  ctx.note(`approval needed: ${title}${detail === "" ? "" : `\n  ${detail}`}`);
  const answer = await ctx.io.readLine("allow? [y]es once / [t]his turn / [s]ession / [N]o: ");
  if (answer === null) {
    return { approved: false, reason: "no input to ask" };
  }
  const duration = DURATIONS[answer.trim().toLowerCase()];
  return duration === undefined ? { approved: false, reason: "declined at the terminal" } : { approved: true, duration };
}

type Question = { readonly id: string; readonly title: string; readonly description?: string; readonly multiple?: boolean; readonly options?: readonly { readonly id: string; readonly label?: string; readonly title?: string }[] };

async function askQuestions(ctx: Context, questions: readonly Question[]): Promise<{ questionId: string; chosen: string[]; custom?: string }[]> {
  const replies: { questionId: string; chosen: string[]; custom?: string }[] = [];
  for (const question of questions) {
    const options = question.options ?? [];
    ctx.note(`question: ${question.title}${question.description ? `\n  ${question.description}` : ""}`);
    options.forEach((option, index) => ctx.note(`  ${index + 1}) ${option.label ?? option.title ?? option.id}`));
    const line = (await ctx.io.readLine("answer: ")) ?? "";
    const picks = line.split(",").map((part) => part.trim());
    const chosen = picks.every((pick) => /^\d+$/.test(pick) && options[Number(pick) - 1] !== undefined) ? picks.map((pick) => options[Number(pick) - 1]!.id) : [];
    replies.push(chosen.length > 0 ? { questionId: question.id, chosen } : { questionId: question.id, chosen: [], custom: line });
  }
  return replies;
}


const textOf = (message: { readonly content?: readonly { readonly kind: string; readonly text?: string }[] }): string =>
  (message.content ?? []).filter((part) => part.kind === "text").map((part) => part.text ?? "").join("");

export type FollowOptions = {
  readonly yes?: boolean;
  readonly onApproval?: ApprovalMode;
  readonly after?: string;
  readonly noDeltas?: boolean;
  readonly timeoutSeconds?: number;
};

export async function followTurn(ctx: Context, sessionId: string, turnId: string, options: FollowOptions = {}): Promise<TurnResult> {
  const { client, json, io } = ctx;
  const mode: ApprovalMode = options.yes === true ? "yes" : (options.onApproval ?? "ask");
  const streamed = new Set<string>();
  const handled = new Set<string>();
  let state: string | null = null;
  let text = "";
  let wrote = false;
  let unanswered = false;
  let timedOut = false;
  let stop = false;
  const write = (piece: string): void => {
    if (piece === "") {
      return;
    }
    text += piece;
    if (!json) {
      io.stdout(piece);
      wrote = true;
    }
  };

  const guard = new AbortController();
  const relay = (): void => guard.abort();
  if (io.signal?.aborted === true) {
    guard.abort();
  } else {
    io.signal?.addEventListener("abort", relay, { once: true });
  }
  const timer =
    options.timeoutSeconds === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          guard.abort();
        }, options.timeoutSeconds * 1000);

  let interrupted: AgentError | null = null;
  try {
    const input = { sessionId, turnId, ...(options.after === undefined ? {} : { after: options.after }), ...(options.noDeltas === true ? { includeDeltas: false } : {}) };
    for await (const line of client.turns.follow(input, { signal: guard.signal })) {
      if (json) {
        io.stdout(`${JSON.stringify(line)}\n`);
      }
      const event: FeedEvent = eventOf(line);
      state = (await react(event)) ?? state;
      if (stop) {
        break;
      }
    }
  } catch (error) {
    if (isAgentError(error) && error.code === CLIENT_ERROR_CODES.aborted) {
      interrupted = error;
    } else {
      throw error;
    }
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    io.signal?.removeEventListener("abort", relay);
  }
  if (interrupted === null && state === null && guard.signal.aborted) {
    interrupted = new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "interrupted" });
  }
  if (interrupted !== null || stop) {
    await client.turns.cancel({ sessionId, turnId }).catch(() => undefined);
    state = "canceled";
    if (interrupted !== null && !timedOut) {
      ctx.note("canceled");
      throw interrupted;
    }
    if (timedOut) {
      ctx.note(`timed out after ${options.timeoutSeconds}s: the turn was canceled`);
    }
  }
  if (wrote) {
    io.stdout("\n");
  }
  if (state === null) {
    state = (await client.turns.get({ sessionId, turnId })).turn.state;
  }
  ctx.note(`session ${sessionId}  turn ${turnId}  ${state}`);
  return { sessionId, turnId, state, queued: false, text, unanswered, timedOut, detached: false };

  async function react(event: FeedEvent): Promise<string | undefined> {
    switch (event.kind) {
      case FEED.delta:
        if (event.delta?.kind === "text" && typeof event.delta.text === "string") {
          if (typeof event.messageId === "string") {
            streamed.add(event.messageId);
          }
          write(event.delta.text);
        }
        return undefined;
      case FEED.appended:
        if (event.message?.role === "assistant" && !streamed.has(event.message.id ?? "")) {
          write(textOf(event.message));
        }
        return undefined;
      case FEED.toolStarted:
        ctx.note(`tool ${event.call?.name}: ${inline(event.call?.input ?? {}, 120)}`);
        return undefined;
      case FEED.toolApprovalDenied:
        ctx.note(`tool ${event.call?.name} was denied${event.reason ? `: ${event.reason}` : ""}`);
        return undefined;
      case FEED.modelFailed:
        ctx.note(`model failed: ${inline(event.error ?? "", 200)}`);
        return undefined;
      case FEED.toolApprovalRequested:
        await decide(event.askId ?? `approve:${event.call?.toolUseId}`, `tool ${event.call?.name}`, inline(event.call?.input ?? {}, 200));
        return undefined;
      case FEED.permissionRequested:
        await decide(event.ask?.id, event.ask?.title ?? "permission", event.ask?.description ?? "");
        return undefined;
      case FEED.askRequested:
        if (event.ask?.kind === "question") {
          await question(event.ask.id, event.ask.questions ?? []);
        } else {
          await decide(event.ask?.id, event.ask?.title ?? "approval", event.ask?.description ?? "");
        }
        return undefined;
      case FEED.turnEnded:
        return typeof event.state === "string" && TurnState.safeParse(event.state).success ? event.state : undefined;
      default:
        return undefined;
    }
  }

  async function answer(askId: string, decision: Decision): Promise<void> {
    await client.turns.answer({
      sessionId,
      turnId,
      askId,
      approved: decision.approved,
      ...(decision.duration === undefined ? {} : { duration: decision.duration }),
      ...(decision.reason === undefined ? {} : { reason: decision.reason }),
    });
  }

  async function decide(askId: string | undefined, title: string, detail: string): Promise<void> {
    if (askId === undefined || handled.has(askId)) {
      return;
    }
    handled.add(askId);
    switch (mode) {
      case "wait":
        ctx.note(`waiting for someone to answer ${askId}: ${title}${detail === "" ? "" : ` (${detail})`}`);
        return;
      case "no":
        ctx.note(`denied (--on-approval no): ${title}`);
        await answer(askId, { approved: false, reason: "denied by --on-approval no" });
        return;
      case "fail":
        ctx.note(`approval ${askId} needed and nobody to ask: ${title}${detail === "" ? "" : ` (${detail})`}; canceling the turn (--on-approval fail)`);
        await answer(askId, { approved: false, reason: "no one to ask (--on-approval fail)" });
        unanswered = true;
        stop = true;
        return;
      default:
        await answer(askId, await askApproval(ctx, title, detail, mode === "yes"));
    }
  }

  async function question(askId: string, questions: readonly Question[]): Promise<void> {
    if (handled.has(askId)) {
      return;
    }
    handled.add(askId);
    if (mode === "ask") {
      await client.turns.answer({ sessionId, turnId, askId, replies: await askQuestions(ctx, questions) });
    } else if (mode === "wait") {
      ctx.note(`waiting for someone to answer the question ${askId}`);
    } else {
      ctx.note(`question ${askId} needs a person and --on-approval ${mode} cannot answer it; canceling the turn`);
      unanswered = true;
      stop = true;
    }
  }
}

export async function runTurn(ctx: Context, sessionId: string, message: string, options: Partial<TurnOptions> & { readonly yes?: boolean } = {}): Promise<TurnResult> {
  const started = await ctx.client.turns.start(startInputOf(sessionId, message, options));
  const turnId = started.turn?.id ?? null;
  const base = { sessionId, state: null, text: "", unanswered: false, timedOut: false };
  if (turnId === null) {
    ctx.note(`queued behind the turn in flight (${started.waitingOn?.queueDepth ?? "?"} waiting)`);
    if (ctx.json) {
      ctx.print(started, () => "");
    }
    return { ...base, turnId: null, queued: true, detached: false };
  }
  if (options.detach === true) {
    ctx.print(started, () => turnId);
    return { ...base, turnId, queued: false, detached: true };
  }
  return followTurn(ctx, sessionId, turnId, {
    ...(options.yes === true ? { yes: true } : {}),
    ...(options.onApproval === undefined ? {} : { onApproval: options.onApproval }),
    ...(options.timeoutSeconds === undefined ? {} : { timeoutSeconds: options.timeoutSeconds }),
  });
}

export const turnSucceeded = (result: TurnResult): boolean => result.queued || result.detached || result.state === FINAL_STATE;
