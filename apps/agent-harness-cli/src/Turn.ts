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
  /** The state the turn ended in; null when the message was queued behind a turn in flight (or `--detach`). */
  readonly state: string | null;
  readonly queued: boolean;
  /** The answer's text as it was written to standard output (empty when there was none). */
  readonly text: string;
  /** An approval or a question nobody could answer (`--on-approval fail`, or no terminal): the turn was canceled. */
  readonly unanswered: boolean;
  /** `--timeout` ran out: the turn was canceled. */
  readonly timedOut: boolean;
  /** `--detach`: the turn was started and not followed. */
  readonly detached: boolean;
};

/** What to do when a turn asks for a yes or a question: `ask` in the terminal, `yes` once, `no`, `fail` (cancel the turn, exit 10), `wait` for someone else to answer. */
export const APPROVAL_MODES = ["ask", "yes", "no", "fail", "wait"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

/**
 * The approval policy of a run: `--yes` is `yes`; `--on-approval` says one; without either it is `ask` when a person is at the terminal
 * (standard input is a terminal and not `--no-input`) and `fail` when not, so a script never hangs on a prompt nobody reads.
 */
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

/** `k=v` items to a map of strings; an item without `=` or with an empty key is a `UsageError`. */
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

/** A value of `--set`: a number, a boolean, null or JSON when it reads as one, else the text itself. */
function typed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The `settings` of one turn: the `--set key=value` items (a dotted key nests: `generation.text.temperature=0.2`), then `--model` and `--reasoning` at `generation.text`. Undefined when none is given. */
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

/** What a command passes to `runTurn`: the per-turn flags every command that starts a turn shares. */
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

/** Reads `--on-approval`, `--yes`, `--timeline`, `--model`, `--reasoning`, `--set`, `--instructions`, `--idempotency-key`, `--metadata`, `--detach` and `--timeout`. */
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
  // a bad pair is a usage error before a session is made or a message is sent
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

/** The `turns.start` input of a message and the per-turn options; `expandCommands` stays on (a `/name` line is a command). */
export function startInputOf(sessionId: string, message: string, options: Partial<TurnOptions>): StartInput {
  const settings = settingsOf(options.set ?? [], options.model, options.reasoning);
  const metadata = parsePairs(options.metadata ?? [], "metadata");
  return {
    sessionId,
    message,
    expandCommands: true,
    ...(options.timeline === undefined ? {} : { timelineId: options.timeline }),
    ...(settings === undefined ? {} : { settings }),
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
    ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
  };
}

type Decision = { readonly approved: boolean; readonly duration?: "once" | "turn" | "session"; readonly reason?: string };

const DURATIONS: Readonly<Record<string, "once" | "turn" | "session">> = { y: "once", yes: "once", t: "turn", turn: "turn", s: "session", session: "session" };

/** Asks the person whether a tool may run. Nothing typed, or the end of input, is a no. */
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

/** Asks the questions of a turn one by one; a number picks an option (`1,3` for several), any other text is the person's own answer. */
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


/** Text of the text parts of an assistant message. */
const textOf = (message: { readonly content?: readonly { readonly kind: string; readonly text?: string }[] }): string =>
  (message.content ?? []).filter((part) => part.kind === "text").map((part) => part.text ?? "").join("");

export type FollowOptions = {
  /** Shorthand for `onApproval: "yes"`. */
  readonly yes?: boolean;
  readonly onApproval?: ApprovalMode;
  /** Resume the feed after this cursor (a seq). */
  readonly after?: string;
  /** Leave out the model's token stream: the answer prints whole when its message lands. */
  readonly noDeltas?: boolean;
  /** Cancel the turn when this many seconds have passed without its end. */
  readonly timeoutSeconds?: number;
};

/**
 * Follows a turn that exists to its end: the answer streams to standard output as it is written, tool calls and approvals go to standard
 * error, an ask is answered by the approval policy. With `--json` every feed line is printed as one JSON line and nothing else. Ctrl+C
 * cancels this turn only and raises the SDK's `aborted` error; `timeoutSeconds` cancels it and returns with `timedOut`.
 */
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

  // Ctrl+C and the timeout both end the follow through one signal of our own, so only this turn is canceled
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

  /** One feed event; returns the turn's state when it is the end. */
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
        // the host's turn.ended carries the outcome (`completed`), not a turn state: only a turn state counts, else the record is read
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

  /** A question can only be answered by a person: `ask` prompts, `wait` leaves it, any other policy cannot answer it. */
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

/**
 * Sends one message and follows the turn to its end (`followTurn`). `--detach` prints the turn and returns at once. A message that starts
 * with /name is a command when one has that name (docs/COMMANDS.md): the engine expands a prompt command.
 */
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
