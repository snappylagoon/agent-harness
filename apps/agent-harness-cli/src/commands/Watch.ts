/**
 * The watch and wait commands: they follow a subscription of the server (or poll, where the push is not enough) and print what happens.
 *
 * The watches are views over the host's event bus: every notification's cursor is the seq of its event, and every watch takes `after`.
 * `approvals.watch` sends the CURRENT waiting items first (without `after`), then pushes the asks and the turns that start waiting, live;
 * `approvals wait` still polls `approvals.waiting` every `--interval` seconds. A `{ kind: "gap", floor, head }` event means the
 * subscriber fell below the bus's retention floor: events were lost. `host.events` needs the scope admin.operator
 * (the inventory also names it `admin events`; Admin.ts is not ours, so it is registered only as `host events`).
 *
 * Exit codes: 0 done, 130 Ctrl+C, 3 connection lost for good (see `watch()` in ../Watch.ts), and `WAIT_TIMEOUT_EXIT` (124, the code of
 * timeout(1)) when a `wait` ran out of time.
 */
import { TERMINAL_TURN_STATES } from "@agent-harness/protocol";
import type { EventStream } from "@agent-harness/client-sdk";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import { FEED, eventOf } from "../Feed";
import type { FeedEvent } from "../Feed";
import { inline, orNone, renderTable, shorten } from "../Format";
import { WATCH_FLAGS, watch } from "../Watch";
import type { WatchEvent } from "../Watch";

/** What `approvals wait`, `jobs wait` exit with when the time given by `--timeout` ran out: not 1, 2, 3 or 130. */
export const WAIT_TIMEOUT_EXIT = 124;

/** How many times a dropped connection is answered with a new subscription unless `--reconnect-attempts` says otherwise. */
export const DEFAULT_RECONNECT_ATTEMPTS = 3;

/** Seconds between two polls of `approvals wait`. */
export const DEFAULT_POLL_SECONDS = 3;

const WAIT_EXIT_HELP = `Exit 0 when done, ${WAIT_TIMEOUT_EXIT} when --timeout ran out, 130 on Ctrl+C.`;

const TERMINAL: ReadonlySet<string> = new Set(TERMINAL_TURN_STATES);

/** The SDK stream as the `watch()` helper reads it: each event with the cursor of the stream at that moment; closed at the end. */
async function* wrap(stream: EventStream<unknown>): AsyncGenerator<WatchEvent> {
  try {
    for await (const event of stream) {
      yield { cursor: stream.cursor, event };
    }
  } finally {
    await stream.close();
  }
}

/** A source that opens a new stream from the last cursor, so a dropped connection resumes. */
const reopening = (open: (cursor: string | null) => EventStream<unknown>) => (cursor: string | null): AsyncIterable<WatchEvent> => wrap(open(cursor));

/** `--reconnect-attempts <n>` / `--no-reconnect`. */
function reconnectAttempts(ctx: Context): number {
  if (ctx.flags.bool("no-reconnect")) {
    return 0;
  }
  const attempts = ctx.flags.number("reconnect-attempts") ?? DEFAULT_RECONNECT_ATTEMPTS;
  if (!Number.isInteger(attempts) || attempts < 0) {
    throw new UsageError("--reconnect-attempts is a whole number, 0 or more");
  }
  return attempts;
}

/** A positive number of seconds from a flag. */
function seconds(ctx: Context, name: string): number | undefined {
  const value = ctx.flags.number(name);
  if (value !== undefined && !(value > 0)) {
    throw new UsageError(`--${name} is a number of seconds above 0`);
  }
  return value;
}

type Ev = Record<string, any>;

const humanApproval = (event: unknown): string => {
  const e = event as Ev;
  if (e.approval !== undefined) {
    return `${e.change}  ask ${e.approval.askId}  ${e.approval.tool}  ${shorten(e.approval.title, 60)}  (raised in ${e.approval.raisedSessionId})`;
  }
  if (e.turn !== undefined) {
    return `${e.change}  ask ${e.turn.askId}  ${e.turn.tool}  ${shorten(e.turn.title, 60)}  (session ${e.turn.sessionId} turn ${e.turn.turnId})`;
  }
  return `${e.change}  ask ${e.askId}  (turn ${e.turnId})`;
};

const humanSession = (event: unknown): string => {
  const e = event as Ev;
  return e.change === "deleted" ? `deleted  ${e.session.id}` : `${e.change}  ${e.session.id}  ${e.session.state}  ${shorten(e.session.title, 50)}`;
};

const humanJob = (event: unknown): string => {
  const e = event as Ev;
  return `${e.change}  job ${e.job.id}  ${e.job.tool}  ${e.job.state}`;
};

const humanMemory = (event: unknown): string => {
  const e = event as Ev;
  return `${e.action}  ${e.sessionId}  ${(e.memoryIds ?? []).join(",")}${e.newStatement ? `  ${shorten(e.newStatement, 60)}` : ""}`;
};

const humanHost = (event: unknown): string => {
  const e = event as Ev;
  return `${e.kind}  ${e.loop}${e.error ? `  ${e.error.message}` : ""}`;
};

const approvalsWatch: Command = {
  path: ["approvals", "watch"],
  summary: "Follow asks as they are raised and settled (the current ones first, then live)",
  usage: "[session-id]",
  min: 0,
  max: 1,
  client: true,
  flags: [...WATCH_FLAGS],
  examples: ["agha approvals watch", "agha approvals watch ses_1 --json"],
  async run(ctx) {
    const sessionId = ctx.args[0];
    const params = sessionId === undefined ? {} : { sessionId };
    return await watch(ctx, reopening(() => ctx.client.approvals.watch(params)), { human: humanApproval, reconnectAttempts: reconnectAttempts(ctx), onReconnect: "connection lost, reconnecting (the current asks are sent again)" });
  },
};

type WaitingItem = { readonly sessionId: string; readonly turnId: string; readonly askId: string; readonly kind: string; readonly tool: string; readonly title: string };

/** Sleeps `ms`, or until Ctrl+C. */
const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(handle);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const handle = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

const approvalsWait: Command = {
  path: ["approvals", "wait"],
  summary: `Wait until asks are waiting for a person (--count, default 1), polling every --interval seconds. ${WAIT_EXIT_HELP}`,
  usage: "[session-id]",
  min: 0,
  max: 1,
  client: true,
  flags: [
    flag("timeout", "number", "Give up after this many seconds (no limit by default)", { value: "<seconds>" }),
    flag("count", "number", "Wait for this many asks (default 1)", { value: "<n>" }),
    flag("interval", "number", `Seconds between two polls (default ${DEFAULT_POLL_SECONDS})`, { value: "<seconds>" }),
  ],
  examples: ["agha approvals wait --timeout 600", "agha approvals wait ses_1 --count 2 --interval 1 --json"],
  async run(ctx) {
    const sessionId = ctx.args[0];
    const timeout = seconds(ctx, "timeout");
    const interval = seconds(ctx, "interval") ?? DEFAULT_POLL_SECONDS;
    const count = ctx.flags.number("count") ?? 1;
    if (!Number.isInteger(count) || count < 1) {
      throw new UsageError("--count is a whole number, 1 or more");
    }
    const { signal } = ctx.io;
    const deadline = timeout === undefined ? Infinity : Date.now() + timeout * 1000;
    const seen = new Set<string>();
    const found: WaitingItem[] = [];
    // The push does not carry a turn's own asks (see the file header), so the waiting list is polled: first page, oldest first.
    while (found.length < count) {
      const page = await ctx.client.approvals.waiting({ limit: 500 }, signal === undefined ? {} : { signal });
      for (const item of page.items as readonly WaitingItem[]) {
        const key = `${item.sessionId}/${item.turnId}/${item.askId}`;
        if ((sessionId === undefined || item.sessionId === sessionId) && !seen.has(key)) {
          seen.add(key);
          found.push(item);
        }
      }
      if (found.length >= count) {
        break;
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        break;
      }
      await sleep(Math.min(interval * 1000, left), signal);
      if (signal?.aborted === true) {
        return EXIT.interrupted;
      }
    }
    const asks = found;
    ctx.print({ items: asks }, () => orNone(renderTable(["session", "turn", "ask", "kind", "tool", "what"], asks.map((w) => [w.sessionId, w.turnId, w.askId, w.kind, w.tool, shorten(w.title, 50)])), asks.length, "asks waiting"));
    if (found.length < count) {
      ctx.note(`timed out after ${timeout} s: ${found.length} of ${count} asks`);
      return WAIT_TIMEOUT_EXIT;
    }
    return EXIT.ok;
  },
};

const sessionsWatch: Command = {
  path: ["sessions", "watch"],
  summary: "Follow changes to one session, or to every session you can see. --after resumes from a cursor of an earlier run (--json prints it on every line)",
  usage: "[session-id]",
  min: 0,
  max: 1,
  client: true,
  flags: [flag("after", "string", "Resume after this cursor", { value: "<cursor>" }), ...WATCH_FLAGS],
  examples: ["agha sessions watch", "agha sessions watch ses_1 --after 2026-12-02T10:00:00.000Z~ses_1 --json"],
  async run(ctx) {
    const sessionId = ctx.args[0];
    const after = ctx.flags.string("after");
    // a reconnect passes the cursor of the last event; the first open passes --after
    const open = (cursor: string | null) => {
      const resume = cursor ?? after;
      return ctx.client.sessions.watch({ ...(sessionId === undefined ? {} : { sessionId }), ...(resume === undefined ? {} : { after: resume }) });
    };
    return await watch(ctx, reopening(open), { human: humanSession, reconnectAttempts: reconnectAttempts(ctx), onReconnect: "connection lost, reconnecting from the last cursor" });
  },
};

/** The line a person reads for one feed event, or null for one not worth a line. */
function feedLine(event: FeedEvent): string | null {
  switch (event.kind) {
    case FEED.appended: {
      const text = ((event.message?.content ?? []) as readonly { kind: string; text?: string }[]).filter((part) => part.kind === "text").map((part) => part.text ?? "").join("");
      return text === "" ? null : `${event.message?.role ?? "message"}: ${text}`;
    }
    case FEED.toolStarted:
      return `tool ${event.call?.name}: ${inline(event.call?.input ?? {}, 120)}`;
    case FEED.toolApprovalRequested:
      return `approval asked: tool ${event.call?.name}  ${event.askId ?? ""}`.trimEnd();
    case FEED.askRequested:
    case FEED.permissionRequested:
      return `ask ${event.ask?.id ?? ""}: ${event.ask?.title ?? ""}`.trimEnd();
    case FEED.toolApprovalDenied:
      return `tool ${event.call?.name} denied${event.reason ? `: ${event.reason}` : ""}`;
    case FEED.modelFailed:
      return `model failed: ${inline(event.error ?? "", 200)}`;
    case FEED.turnEnded:
      return `turn ended: ${event.state ?? ""}`;
    default:
      return null;
  }
}

const sessionsTail: Command = {
  path: ["sessions", "tail"],
  summary: "Follow a session's turns as they run: the turn running now (with --from-start every turn from the first) and each turn that starts later. Ends on Ctrl+C",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("from-start", "boolean", "Replay the finished turns first (turns.list, then each turn's feed)"), ...WATCH_FLAGS],
  examples: ["agha sessions tail ses_1", "agha sessions tail ses_1 --from-start --json"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    const fromStart = ctx.flags.bool("from-start");
    // kept across a reconnect: the turns that are done, and where the turn in flight stopped
    const done = new Set<string>();
    const resume = new Map<string, string>();
    let first = true;
    // `sessions.watch` says the session changed (a turn started); `turns.list` says which turn, `turns.follow` is its feed.
    async function* tail(): AsyncGenerator<WatchEvent> {
      const changes = ctx.client.sessions.watch({ sessionId });
      try {
        for (;;) {
          const turns = (await ctx.client.turns.list({ sessionId })).items;
          if (first) {
            first = false;
            for (const turn of turns) {
              if (!fromStart && TERMINAL.has(turn.state)) {
                done.add(turn.id);
              }
            }
          }
          const next = [...turns].sort((a, b) => a.depth - b.depth).find((turn) => !done.has(turn.id));
          if (next !== undefined) {
            const after = resume.get(next.id);
            const feed = ctx.client.turns.follow({ sessionId, turnId: next.id, ...(after === undefined ? {} : { after }), includeDeltas: ctx.json }, ctx.io.signal === undefined ? {} : { signal: ctx.io.signal });
            try {
              for await (const line of feed) {
                if (feed.cursor !== null) {
                  resume.set(next.id, feed.cursor);
                }
                if (ctx.json || feedLine(eventOf(line)) !== null) {
                  yield { cursor: feed.cursor, event: line };
                }
              }
            } finally {
              await feed.close();
            }
            done.add(next.id);
            continue;
          }
          const change = await changes.next();
          if (change.done === true) {
            return;
          }
        }
      } finally {
        await changes.close();
      }
    }
    return await watch(ctx, () => tail(), { human: (line) => feedLine(eventOf(line)) ?? "", reconnectAttempts: reconnectAttempts(ctx), onReconnect: "connection lost, reconnecting (the turn in flight continues from its last event)" });
  },
};

const jobsWatch: Command = {
  path: ["jobs", "watch"],
  summary: "Follow the background jobs of a session as they start and settle (the running ones first)",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [...WATCH_FLAGS],
  examples: ["agha jobs watch ses_1", "agha jobs watch ses_1 --json"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    return await watch(ctx, reopening(() => ctx.client.jobs.watch({ sessionId })), { human: humanJob, reconnectAttempts: reconnectAttempts(ctx), onReconnect: "connection lost, reconnecting (the running jobs are sent again)" });
  },
};

const jobsWait: Command = {
  path: ["jobs", "wait"],
  summary: `Wait until the jobs of a session that are running now have settled (exit 0 at once when none runs). ${WAIT_EXIT_HELP}`,
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("timeout", "number", "Give up after this many seconds (no limit by default)", { value: "<seconds>" }), ...WATCH_FLAGS],
  examples: ["agha jobs wait ses_1 --timeout 300"],
  async run(ctx) {
    const sessionId = ctx.args[0]!;
    const timeout = seconds(ctx, "timeout");
    const running = await ctx.client.jobs.list({ sessionId, states: ["running"] });
    if (running.items.length === 0) {
      ctx.print(running, () => "no running jobs");
      return EXIT.ok;
    }
    // A job that settled between the list and the subscription is not seen again: --timeout bounds the wait.
    const pending = new Set<string>(running.items.map((job) => job.id));
    let settled = false;
    const code = await watch(ctx, reopening(() => ctx.client.jobs.watch({ sessionId })), {
      human: humanJob,
      reconnectAttempts: reconnectAttempts(ctx),
      onReconnect: "connection lost, reconnecting",
      ...(timeout === undefined ? {} : { timeoutMs: timeout * 1000 }),
      stopWhen: (event) => {
        const { change, job } = event as { change: string; job: { id: string } };
        if (change === "started") {
          pending.add(job.id);
        } else {
          pending.delete(job.id);
        }
        settled = pending.size === 0;
        return settled;
      },
    });
    if (code === EXIT.ok && !settled) {
      ctx.note(`timed out: ${pending.size} job(s) still running`);
      return WAIT_TIMEOUT_EXIT;
    }
    return code;
  },
};

const memoryWatch: Command = {
  path: ["memory", "watch"],
  summary: "Follow memory changes of a session, or of every session of the tenant (a tenant admin). It has no --after: a reconnect can lose events",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("session", "string", "Only this session", { value: "<session-id>" }), ...WATCH_FLAGS],
  examples: ["agha memory watch --session ses_1"],
  async run(ctx) {
    const sessionId = ctx.flags.string("session");
    return await watch(ctx, reopening(() => ctx.client.memory.watch(sessionId === undefined ? {} : { sessionId })), { human: humanMemory, reconnectAttempts: reconnectAttempts(ctx), onReconnect: "connection lost, reconnecting" });
  },
};

const hostEvents: Command = {
  path: ["host", "events"],
  summary: "Follow the host's loop ticks (needs the admin.operator scope; the inventory also calls it `admin events`)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [...WATCH_FLAGS],
  examples: ["agha host events --json"],
  async run(ctx) {
    return await watch(ctx, reopening(() => ctx.client.host.events({})), { human: humanHost, reconnectAttempts: reconnectAttempts(ctx), onReconnect: "connection lost, reconnecting" });
  },
};

export const WATCH_COMMANDS: readonly Command[] = [approvalsWatch, approvalsWait, sessionsWatch, sessionsTail, jobsWatch, jobsWait, memoryWatch, hostEvents];
