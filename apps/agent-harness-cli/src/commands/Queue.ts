import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderTable, shorten } from "../Format";
import { readInput } from "../Input";

const text = (message: { readonly content?: readonly { readonly kind: string; readonly text?: string }[] }): string =>
  (message.content ?? []).map((part) => (part.kind === "text" ? (part.text ?? "") : `<${part.kind}>`)).join(" ");

const ls: Command = {
  path: ["queue", "ls"],
  summary: "The messages waiting behind the turn in flight, in order (--all: every request and what became of it)",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("all", "boolean", "Every request, newest first, with its state"), flag("limit", "number", "How many to list", { value: "<n>" })],
  examples: ["agha queue ls ses_1", "agha queue ls ses_1 --all --limit 50"],
  async run(ctx) {
    const limit = ctx.flags.number("limit");
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new UsageError("--limit is a whole number of 1 or more");
    }
    // the queue list has no cursor: `--all` is the server's own flag (every request), so `paged` is not used
    const result = await ctx.client.turns.queue.list({ sessionId: ctx.args[0]!, ...(ctx.flags.bool("all") ? { all: true } : {}), ...(limit === undefined ? {} : { limit }) });
    ctx.print(result, () =>
      orNone(
        renderTable(["pos", "id", "kind", "state", "by", "message", "created"], result.items.map((q) => [q.position, q.id, q.kind, q.state, q.authorId, shorten(text(q.content), 60), q.createdAt])),
        result.items.length,
        "queued messages",
      ),
    );
  },
};

const rm: Command = {
  path: ["queue", "rm"],
  summary: "Take a queued message back",
  usage: "<session-id> <request-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha queue rm ses_1 req_2 --yes"],
  async run(ctx) {
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`withdraw queued message ${ctx.args[1]}? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not removed: pass --yes, or answer y");
      }
    }
    const result = await ctx.client.turns.queue.withdraw({ sessionId: ctx.args[0]!, requestId: ctx.args[1]! });
    ctx.print(result, () => (result.withdrawn ? `withdrew ${result.request.id}` : `${result.request.id} was not withdrawn (${result.request.state})`));
  },
};

const promote: Command = {
  path: ["queue", "promote"],
  summary: "Make a queued message a steer of the turn in flight",
  usage: "<session-id> <request-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha queue promote ses_1 req_2"],
  async run(ctx) {
    const result = await ctx.client.turns.queue.promote({ sessionId: ctx.args[0]!, requestId: ctx.args[1]! });
    ctx.print(result, () => `promoted ${result.request.id} (now ${result.request.kind})`);
  },
};

const edit: Command = {
  path: ["queue", "edit"],
  summary: "Replace the text of a queued message (the message, or - for standard input); --release frees a lease left behind",
  usage: "<session-id> <request-id> [message|-]",
  min: 2,
  max: 3,
  client: true,
  flags: [flag("release", "string", "Release this edit lease without changing the text", { value: "<lease-id>" })],
  examples: ['agha queue edit ses_1 req_2 "the corrected question"', "agha queue edit ses_1 req_2 --release lse_1"],
  async run(ctx) {
    const [sessionId, requestId] = [ctx.args[0]!, ctx.args[1]!];
    const release = ctx.flags.string("release");
    if (release !== undefined) {
      if (ctx.args[2] !== undefined) {
        throw new UsageError("--release takes no message");
      }
      const released = await ctx.client.turns.queue.edit.cancel({ sessionId, requestId, leaseId: release });
      ctx.print(released, () => (released.released ? `released ${release}` : `${release} was not held`));
      return;
    }
    const given = ctx.args[2] ?? "-";
    const message = given === "-" ? (await readInput(ctx.io, "-")).replace(/\n$/, "") : given;
    if (message === "") {
      throw new UsageError("the new message is empty");
    }
    const lease = await ctx.client.turns.queue.edit.begin({ sessionId, requestId });
    try {
      const done = await ctx.client.turns.queue.edit.commit({ sessionId, requestId, leaseId: lease.leaseId, message });
      ctx.print(done, () => `edited ${done.request.id}`);
    } catch (error) {
      await ctx.client.turns.queue.edit.cancel({ sessionId, requestId, leaseId: lease.leaseId }).catch(() => undefined);
      throw error;
    }
  },
};

export const QUEUE_COMMANDS: readonly Command[] = [ls, rm, promote, edit];
