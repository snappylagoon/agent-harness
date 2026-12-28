import { TERMINAL_TURN_STATES } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import { FINAL_STATE } from "../Feed";
import { orNone, renderPairs, renderTable, shorten } from "../Format";
import { readInput } from "../Input";
import { approvalPolicy, followTurn, turnSucceeded } from "../Turn";
import type { TurnResult } from "../Turn";

const isTerminal = (state: string): boolean => (TERMINAL_TURN_STATES as readonly string[]).includes(state);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const exitOf = (result: TurnResult): number => (result.unanswered ? EXIT.approvalUnanswered : turnSucceeded(result) ? EXIT.ok : EXIT.turnFailed);

const FOLLOW_FLAGS = [
  flag("after", "string", "Resume the feed after this seq", { value: "<seq>" }),
  flag("no-deltas", "boolean", "Leave out the token stream: the answer prints whole"),
  flag("yes", "boolean", "Approve every tool call without asking (same as --on-approval yes)", { short: "y" }),
  flag("on-approval", "string", "When the turn asks: ask (terminal), yes, no, fail (exit 10) or wait; default ask at a terminal, else fail", { value: "<mode>" }),
] as const;

async function follow(ctx: Context, sessionId: string, turnId: string): Promise<number> {
  const after = ctx.flags.string("after");
  const result = await followTurn(ctx, sessionId, turnId, {
    yes: ctx.flags.bool("yes"),
    onApproval: approvalPolicy(ctx.flags, ctx.io),
    ...(after === undefined ? {} : { after }),
    ...(ctx.flags.bool("no-deltas") ? { noDeltas: true } : {}),
  });
  return exitOf(result);
}

async function waitFor(ctx: Context, sessionId: string, turnId: string, timeoutSeconds: number | undefined): Promise<{ state: string; timedOut: boolean }> {
  const until = timeoutSeconds === undefined ? Number.POSITIVE_INFINITY : Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const got = await ctx.client.turns.get({ sessionId, turnId });
    if (isTerminal(got.turn.state)) {
      return { state: got.turn.state, timedOut: false };
    }
    if (Date.now() >= until || ctx.io.signal?.aborted === true) {
      return { state: got.turn.state, timedOut: true };
    }
    await sleep(1000);
  }
}

const text = (message: { readonly content?: readonly { readonly kind: string; readonly text?: string }[] }): string =>
  (message.content ?? []).map((part) => (part.kind === "text" ? (part.text ?? "") : `<${part.kind}>`)).join(" ");

const ls: Command = {
  path: ["turns", "ls"],
  summary: "The turns of a session by depth, with their state, tokens and cost",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("timeline", "string", "List this timeline", { value: "<id>" })],
  examples: ["agha turns ls ses_1", "agha turns ls ses_1 --timeline tl_2 --json"],
  async run(ctx) {
    const timeline = ctx.flags.string("timeline");
    const result = await ctx.client.turns.list({ sessionId: ctx.args[0]!, ...(timeline === undefined ? {} : { timelineId: timeline }) });
    ctx.print(result, () =>
      orNone(
        renderTable(["depth", "id", "state", "steps", "tools", "tokens", "cost", "started"], result.items.map((t) => [t.depth, t.id, t.state, t.stepsCount, t.toolCallsCount, t.inputTokens + t.outputTokens, t.costUsd, t.startedAt])),
        result.items.length,
        "turns",
      ),
    );
  },
};

const show: Command = {
  path: ["turns", "show"],
  summary: "One turn with its messages (and with --tools its tool calls); --wait lets it end first",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("tools", "boolean", "Also list the tool calls"), flag("wait", "boolean", "Wait for the turn to end first; exit 9 unless it ended in a final answer")],
  examples: ["agha turns show ses_1 trn_1 --tools", "agha turns show ses_1 trn_1 --wait"],
  async run(ctx) {
    const [sessionId, turnId] = [ctx.args[0]!, ctx.args[1]!];
    if (ctx.flags.bool("wait")) {
      await waitFor(ctx, sessionId, turnId, undefined);
    }
    const got = await ctx.client.turns.get({ sessionId, turnId });
    ctx.print(got, () => {
      const t = got.turn;
      const head = renderPairs([
        ["id", t.id],
        ["state", t.state],
        ["depth", t.depth],
        ["steps", t.stepsCount],
        ["tool calls", t.toolCallsCount],
        ["tokens", `${t.inputTokens} in, ${t.outputTokens} out`],
        ["cost", t.costUsd],
        ["started", t.startedAt],
        ["ended", t.endedAt],
        ["cause", t.causeMessage],
      ]);
      const messages = got.messages.map((m) => `[${m.id}] ${m.message.role}: ${shorten(text(m.message), 200)}`);
      const tools = ctx.flags.bool("tools") ? ["", renderTable(["tool", "state", "step", "id"], got.toolCalls.map((c) => [c.call.name, c.state, c.call.step, c.callId]))] : [];
      return [head, "", ...messages, ...tools].join("\n");
    });
    return ctx.flags.bool("wait") && got.turn.state !== FINAL_STATE ? EXIT.turnFailed : EXIT.ok;
  },
};

const followCommand: Command = {
  path: ["turns", "follow"],
  summary: "Attach to a turn and stream it to its end (the answer on standard output)",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [...FOLLOW_FLAGS],
  examples: ["agha turns follow ses_1 trn_1 --no-deltas", "agha turns follow ses_1 trn_1 --after 12 --json"],
  run: (ctx) => follow(ctx, ctx.args[0]!, ctx.args[1]!),
};

const followLatest: Command = {
  path: ["follow"],
  summary: "Attach to the turn of a session that has not ended",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [...FOLLOW_FLAGS],
  examples: ["agha follow ses_1"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    const listed = await ctx.client.turns.list({ sessionId });
    const live = [...listed.items].reverse().find((t) => !isTerminal(t.state));
    if (live === undefined) {
      throw new UsageError(`session ${sessionId} has no turn in flight`);
    }
    return follow(ctx, sessionId, live.id);
  },
};

const wait: Command = {
  path: ["turns", "wait"],
  summary: "Block until a turn ends and print its state; exit 0 on a final answer, else 9",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("timeout", "number", "Give up after this many seconds (exit 9; the turn keeps running)", { value: "<seconds>" })],
  examples: ["agha turns wait ses_1 trn_1 --timeout 300"],
  async run(ctx) {
    const timeout = ctx.flags.number("timeout");
    if (timeout !== undefined && timeout <= 0) {
      throw new UsageError("--timeout needs a number of seconds above 0");
    }
    const [sessionId, turnId] = [ctx.args[0]!, ctx.args[1]!];
    const result = await waitFor(ctx, sessionId, turnId, timeout);
    ctx.print({ sessionId, turnId, ...result }, () => (result.timedOut ? `${result.state} (still running after ${timeout}s)` : result.state));
    return !result.timedOut && result.state === FINAL_STATE ? EXIT.ok : EXIT.turnFailed;
  },
};

const cancel: Command = {
  path: ["turns", "cancel"],
  summary: "Cancel a turn (the one in flight when no turn id is given)",
  usage: "<session-id> [turn-id]",
  min: 1,
  max: 2,
  client: true,
  flags: [flag("reason", "string", "Why", { value: "<text>" }), flag("clear-queue", "boolean", "Also drop the messages waiting behind it")],
  examples: ["agha turns cancel ses_1 --clear-queue"],
  async run(ctx) {
    const reason = ctx.flags.string("reason");
    const result = await ctx.client.turns.cancel({
      sessionId: ctx.args[0]!,
      ...(ctx.args[1] === undefined ? {} : { turnId: ctx.args[1] }),
      ...(reason === undefined ? {} : { reason }),
      ...(ctx.flags.bool("clear-queue") ? { clearQueue: true } : {}),
    });
    ctx.print(result, () => (result.turn === null ? "no turn to cancel" : `${result.turn.id} ${result.changed ? (result.cancelling ? "is being canceled" : "canceled") : `unchanged (${result.turn.state})`}`));
  },
};

const MODES = ["inject", "redirect"] as const;
const WHEN_IDLE = ["next_turn", "refuse"] as const;

const steer: Command = {
  path: ["turns", "steer"],
  summary: "Change the turn in flight: inject a message before its next model call, or redirect it",
  usage: "<session-id> <message|->",
  min: 2,
  max: 2,
  client: true,
  flags: [
    flag("mode", "string", "inject (the default) or redirect", { value: "<mode>" }),
    flag("reason", "string", "A redirect's why", { value: "<text>" }),
    flag("when-idle", "string", "When no turn runs: next_turn (start one, the default) or refuse", { value: "<what>" }),
  ],
  examples: ['agha turns steer ses_1 "use the staging data"', "echo stop and summarise | agha turns steer ses_1 - --mode redirect"],
  async run(ctx) {
    const mode = ctx.flags.string("mode");
    const whenIdle = ctx.flags.string("when-idle");
    const reason = ctx.flags.string("reason");
    if (mode !== undefined && !(MODES as readonly string[]).includes(mode)) {
      throw new UsageError(`--mode is one of ${MODES.join(", ")}`);
    }
    if (whenIdle !== undefined && !(WHEN_IDLE as readonly string[]).includes(whenIdle)) {
      throw new UsageError(`--when-idle is one of ${WHEN_IDLE.join(", ")}`);
    }
    const message = ctx.args[1] === "-" ? (await readInput(ctx.io, "-")).replace(/\n$/, "") : ctx.args[1]!;
    const result = await ctx.client.turns.steer({
      sessionId: ctx.args[0]!,
      message,
      ...(mode === undefined ? {} : { mode: mode as "inject" }),
      ...(reason === undefined ? {} : { reason }),
      ...(whenIdle === undefined ? {} : { whenIdle: whenIdle as "next_turn" }),
    });
    ctx.print(result, () => (result.queued ? `queued as ${result.request.id}` : `steered turn ${result.turn?.id ?? "-"} (request ${result.request.id})`));
  },
};

const calls: Command = {
  path: ["turns", "calls"],
  summary: "The model calls a turn made, with category, tokens and cost",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha turns calls ses_1 trn_1"],
  async run(ctx) {
    const result = await ctx.client.turns.calls({ sessionId: ctx.args[0]!, turnId: ctx.args[1]! });
    const lines = (result.breakdown ?? []).flatMap((line) => [
      [line.category, line.calls, line.inputTokens + line.outputTokens + line.cacheReadTokens + line.cacheWriteTokens, line.costUsd, line.unpricedCalls],
      ...line.parts.map((part) => [`  ${part.part}`, part.calls, part.inputTokens + part.outputTokens + part.cacheReadTokens + part.cacheWriteTokens, part.costUsd, part.unpricedCalls]),
    ]);
    const total = result.totalCostUsd === undefined ? "" : `\ntotal ${result.totalCostUsd} USD${result.unpricedCalls ? `, ${result.unpricedCalls} call(s) not priced` : ""}`;
    ctx.print(result, () =>
      orNone(
        [
          renderTable(["step", "purpose", "category", "model", "in", "out", "cache read", "cost", "at"], result.items.map((c) => [c.step, c.purpose, c.category ?? "-", c.model, c.inputTokens, c.outputTokens, c.cacheReadTokens, c.priced ? c.costUsd : "unpriced", c.at])),
          renderTable(["category", "calls", "tokens", "cost", "not priced"], lines),
        ].join("\n\n") + total,
        result.items.length,
        "model calls",
      ),
    );
  },
};

const RATINGS: Readonly<Record<string, 1 | 3>> = { up: 3, down: 1 };
const SURFACE = "cli";
const MESSAGE_FLAG = flag("message", "string", "Rate or read a message of the turn instead of the turn", { value: "<message-id>" });
const target = (ctx: Context): { sessionId: string; turnId: string; messageId?: string } => {
  const messageId = ctx.flags.string("message");
  return { sessionId: ctx.args[0]!, turnId: ctx.args[1]!, ...(messageId === undefined ? {} : { messageId }) };
};
const tallyLine = (tally: Record<string, number>): string => `tally: ${tally["3"]} up, ${tally["1"]} down, ${tally["2"]} neutral`;

const rate: Command = {
  path: ["feedback", "rate"],
  summary: "Rate an ended turn or one of its messages up or down (an empty --comment clears the comment)",
  usage: "<session-id> <turn-id> <up|down>",
  min: 3,
  max: 3,
  client: true,
  flags: [MESSAGE_FLAG, flag("comment", "string", "A comment (up to 2000 characters)", { value: "<text>" })],
  examples: ["agha feedback rate ses_1 trn_1 up", 'agha feedback rate ses_1 trn_1 down --comment "wrong table"'],
  async run(ctx) {
    const rating = RATINGS[ctx.args[2]!];
    if (rating === undefined) {
      throw new UsageError("the rating is up or down");
    }
    const comment = ctx.flags.string("comment");
    const result = await ctx.client.turns.feedback.rate({ ...target(ctx), rating, ...(comment === undefined ? {} : { comment }), surface: SURFACE });
    ctx.print(result, () => `rated ${ctx.args[2]}${result.changed ? "" : " (unchanged)"}\n${tallyLine(result.tally)}`);
  },
};

const feedbackShow: Command = {
  path: ["feedback", "show"],
  summary: "Your rating of a turn or message, and the tally",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [MESSAGE_FLAG],
  examples: ["agha feedback show ses_1 trn_1"],
  async run(ctx) {
    const result = await ctx.client.turns.feedback.get(target(ctx));
    const mine = result.myRating === null ? "not rated" : result.myRating === 3 ? "up" : result.myRating === 1 ? "down" : String(result.myRating);
    ctx.print(result, () => [`mine: ${mine}${result.myComment ? ` (${result.myComment})` : ""}`, tallyLine(result.tally)].join("\n"));
  },
};

const feedbackRm: Command = {
  path: ["feedback", "rm"],
  summary: "Remove your rating of a turn or message",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [MESSAGE_FLAG, flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha feedback rm ses_1 trn_1 --yes"],
  async run(ctx) {
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`remove your rating of ${ctx.args[1]}? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not removed: pass --yes, or answer y");
      }
    }
    const result = await ctx.client.turns.feedback.remove({ ...target(ctx), surface: SURFACE });
    ctx.print(result, () => `${result.removed ? "removed" : "nothing to remove"}\n${tallyLine(result.tally)}`);
  },
};

export const TURN_COMMANDS: readonly Command[] = [ls, show, followCommand, followLatest, wait, cancel, steer, calls, rate, feedbackShow, feedbackRm];
