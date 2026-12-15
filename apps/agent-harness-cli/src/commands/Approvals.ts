import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { paged, PAGE_FLAGS } from "../Page";
import { orNone, renderTable, shorten, inline } from "../Format";

const ls: Command = {
  path: ["approvals", "ls"],
  summary: "What waits for a person: every turn you can see that asks (or, with a session id, the asks below that session)",
  usage: "[session-id]",
  min: 0,
  max: 1,
  client: true,
  flags: [...PAGE_FLAGS],
  examples: ["agha approvals ls --limit 20", "agha approvals ls --all"],
  async run(ctx) {
    const sessionId = ctx.args[0];
    if (sessionId === undefined) {
      const page = await paged(ctx, (extra) => ctx.client.approvals.waiting(extra));
      ctx.print(page, () => orNone(renderTable(["session", "turn", "ask", "kind", "tool", "what"], page.items.map((w) => [w.sessionId, w.turnId, w.askId, w.kind, w.tool, shorten(w.title, 50)])), page.items.length, "approvals waiting"));
      return;
    }
    if (["limit", "cursor", "all"].some((name) => ctx.flags.has(name))) {
      throw new UsageError("--limit, --cursor and --all page the list of every session's asks, not the asks of one session");
    }
    const page = await ctx.client.approvals.list({ sessionId });
    ctx.print(page, () => orNone(renderTable(["ask", "raised in", "tool", "input"], page.items.map((a) => [a.askId, a.raisedSessionId, a.tool, inline(a.input, 60)])), page.items.length, "pending approvals"));
  },
};

const answer: Command = {
  path: ["approvals", "answer"],
  summary: "Answer an ask: --approve or --deny. With --turn the ask belongs to that turn, otherwise it is a sub-agent's stored ask",
  usage: "<session-id> <ask-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [
    flag("approve", "boolean", "Allow it"),
    flag("deny", "boolean", "Refuse it"),
    flag("reason", "string", "Why (kept with the answer)", { value: "<text>" }),
    flag("duration", "string", "once, turn or session: how long an approval holds (default once)", { value: "<duration>" }),
    flag("turn", "string", "The turn that raised the ask (a waiting turn's own ask)", { value: "<turn-id>" }),
    flag("raised-in", "string", "When two asks below the session share an id: the session that raised this one", { value: "<session-id>" }),
  ],
  examples: ["agha approvals ls", "agha approvals answer ses_1 approve:toolu_9 --turn trn_4 --approve --duration turn"],
  async run(ctx) {
    if (ctx.flags.bool("approve") === ctx.flags.bool("deny")) {
      throw new UsageError("say --approve or --deny");
    }
    const duration = ctx.flags.string("duration");
    if (duration !== undefined && !["once", "turn", "session"].includes(duration)) {
      throw new UsageError("--duration is once, turn or session");
    }
    const approved = ctx.flags.bool("approve");
    const reason = ctx.flags.string("reason");
    const common = { sessionId: ctx.args[0]!, askId: ctx.args[1]!, approved, ...(reason === undefined ? {} : { reason }), ...(duration === undefined ? {} : { duration: duration as "once" }) };
    const turn = ctx.flags.string("turn");
    if (turn !== undefined) {
      const result = await ctx.client.turns.answer({ ...common, turnId: turn });
      ctx.print(result, () => (result.held ? "answered (the turn resumes)" : "answered"));
      return;
    }
    const raised = ctx.flags.string("raised-in");
    const result = await ctx.client.approvals.answer({ ...common, ...(raised === undefined ? {} : { raisedSessionId: raised }) });
    ctx.print(result, () => `${approved ? "approved" : "denied"} ${result.ask.tool}`);
  },
};

const inbox: Command = {
  path: ["approvals", "inbox"],
  summary: "The pending asks you may answer, with who has claimed them",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [...PAGE_FLAGS],
  examples: ["agha approvals inbox"],
  async run(ctx) {
    const page = await paged(ctx, (extra) => ctx.client.approvals.inbox(extra));
    ctx.print(page, () => orNone(renderTable(["approval", "session", "tool", "claimed by"], page.items.map((a) => [a.id, a.rootSessionId, a.tool, a.claimedBy ?? "-"])), page.items.length, "approvals in the inbox"));
  },
};

const claim: Command = {
  path: ["approvals", "claim"],
  summary: "Tell the other approvers you are on a pending ask (advisory, five minutes)",
  usage: "<approval-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha approvals claim apr_1"],
  async run(ctx) {
    const result = await ctx.client.approvals.claim({ approvalId: ctx.args[0]! });
    ctx.print(result, () => `claimed until ${result.expiresAt}`);
  },
};

const release: Command = {
  path: ["approvals", "release"],
  summary: "Drop your claim on a pending ask",
  usage: "<approval-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha approvals release apr_1"],
  async run(ctx) {
    const result = await ctx.client.approvals.release({ approvalId: ctx.args[0]! });
    ctx.print(result, () => (result.released ? "released" : "nothing to release"));
  },
};

export const APPROVAL_COMMANDS: readonly Command[] = [ls, inbox, claim, release, answer];
