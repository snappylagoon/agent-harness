import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";

const STATES: readonly string[] = ["active", "paused", "done", "canceled", "failed"];
const ACCESS: readonly string[] = ["read", "write", "delete"];

type Schedule =
  | { kind: "at"; at: string }
  | { kind: "every"; every_seconds: number; starts_at?: string }
  | { kind: "cron"; expression: string; timezone?: string };

/** The one schedule the flags name; a mix, or none, is a usage error. */
function scheduleOf(ctx: Context): Schedule {
  const at = ctx.flags.string("at");
  const every = ctx.flags.number("every");
  const cron = ctx.flags.string("cron");
  const named = [at, every, cron].filter((v) => v !== undefined).length;
  if (named !== 1) {
    throw new UsageError("name exactly one schedule: --at <time>, --every <seconds> or --cron <expression>");
  }
  const startsAt = ctx.flags.string("starts-at");
  const timezone = ctx.flags.string("timezone");
  if (at !== undefined) {
    if (startsAt !== undefined || timezone !== undefined) {
      throw new UsageError("--starts-at goes with --every, --timezone with --cron");
    }
    return { kind: "at", at };
  }
  if (every !== undefined) {
    if (!Number.isInteger(every) || every < 60) {
      throw new UsageError("--every is a whole number of seconds, 60 or more");
    }
    if (timezone !== undefined) {
      throw new UsageError("--timezone goes with --cron");
    }
    return { kind: "every", every_seconds: every, ...(startsAt === undefined ? {} : { starts_at: startsAt }) };
  }
  if (startsAt !== undefined) {
    throw new UsageError("--starts-at goes with --every");
  }
  return { kind: "cron", expression: cron!, ...(timezone === undefined ? {} : { timezone }) };
}

function when(s: Schedule): string {
  return s.kind === "at" ? `at ${s.at}` : s.kind === "every" ? `every ${s.every_seconds}s` : `cron ${s.expression}${s.timezone === undefined ? "" : ` (${s.timezone})`}`;
}

const timerCreate: Command = {
  path: ["timer", "create"],
  summary: "Set a timer that wakes a session with a message, a tool list and an access level",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("name", "string", "A short name for the timer", { value: "<name>" }),
    flag("template", "string", "The message of each woken turn", { value: "<text>" }),
    flag("tool", "list", "A tool the woken turn may use (repeatable; the exact list)", { value: "<tool>" }),
    flag("access", "string", `The access of the woken turn: ${ACCESS.join(", ")} (default read)`, { value: "<level>" }),
    flag("at", "string", "Fire once at this time (ISO 8601)", { value: "<time>" }),
    flag("every", "number", "Fire every this many seconds (60 or more)", { value: "<seconds>" }),
    flag("starts-at", "string", "With --every: the first time (ISO 8601)", { value: "<time>" }),
    flag("cron", "string", "Fire on this 5-field cron expression", { value: "<expression>" }),
    flag("timezone", "string", "With --cron: an IANA zone (default UTC)", { value: "<zone>" }),
  ],
  examples: [
    'agha timer create ses_1 --name digest --template "Summarize the inbox" --tool read_file --every 3600',
    'agha timer create ses_1 --name standup --template "Post the standup" --cron "0 9 * * 1-5" --timezone Europe/Lisbon --access write',
  ],
  async run(ctx) {
    const name = ctx.flags.string("name");
    const template = ctx.flags.string("template");
    if (name === undefined || template === undefined) {
      throw new UsageError("--name and --template are required");
    }
    const access = ctx.flags.string("access") ?? "read";
    if (!ACCESS.includes(access)) {
      throw new UsageError(`--access ${access}: one of ${ACCESS.join(", ")}`);
    }
    const schedule = scheduleOf(ctx);
    const made = await ctx.client.timers.create({
      sessionId: ctx.args[0]!,
      name,
      schedule: schedule as never,
      template,
      tools: ctx.flags.list("tool"),
      access: access as "read",
    });
    ctx.print(made, () =>
      renderPairs([
        ["id", made.timer.id],
        ["name", made.timer.name],
        ["schedule", when(schedule)],
        ["next due", made.timer.nextDueAt],
        ["approved tools", made.approval.tools.join(", ") || "(none)"],
        ["approved access", made.approval.access],
      ]),
    );
  },
};

const timerLs: Command = {
  path: ["timer", "ls"],
  summary: "List the timers of a session, oldest first",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("state", "string", `Only timers in this state (${STATES.join(", ")})`, { value: "<state>" })],
  examples: ["agha timer ls ses_1", "agha timer ls ses_1 --state active"],
  async run(ctx) {
    const state = ctx.flags.string("state");
    if (state !== undefined && !STATES.includes(state)) {
      throw new UsageError(`--state ${state}: one of ${STATES.join(", ")}`);
    }
    const page = await ctx.client.timers.list({ sessionId: ctx.args[0]!, ...(state === undefined ? {} : { state: state as "active" }) });
    ctx.print(page, () =>
      orNone(
        renderTable(["id", "name", "state", "next due", "fires"], page.items.map((t) => [t.id, t.name, t.state, t.nextDueAt ?? "-", String(t.fireCount)])),
        page.items.length,
        "timers",
      ),
    );
  },
};

const timerShow: Command = {
  path: ["timer", "show"],
  summary: "One timer: schedule, state, times, tools, access and error",
  usage: "<timer-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha timer show tmr_1"],
  async run(ctx) {
    const t = await ctx.client.timers.get({ timerId: ctx.args[0]! });
    ctx.print(t, () =>
      renderPairs([
        ["id", t.id],
        ["session", t.sessionId],
        ["name", t.name],
        ["schedule", when(t.schedule as unknown as Schedule)],
        ["state", t.state],
        ["next due", t.nextDueAt],
        ["last fired", t.lastFiredAt],
        ["fires", String(t.fireCount)],
        ["failures", String(t.failures)],
        ["tools", t.tools.join(", ") || "(none)"],
        ["access", t.access],
        ["error", t.error],
      ]),
    );
  },
};

function change(verb: "pause" | "resume" | "cancel", summary: string): Command {
  return {
    path: ["timer", verb],
    summary,
    usage: "<timer-id>",
    min: 1,
    max: 1,
    client: true,
    flags: [],
    examples: [`agha timer ${verb} tmr_1`],
    async run(ctx) {
      const t = await ctx.client.timers[verb]({ timerId: ctx.args[0]! });
      ctx.print(t, () => `${t.id} is ${t.state}${t.nextDueAt === null ? "" : `, next due ${t.nextDueAt}`}`);
    },
  };
}

export const TIMER_COMMANDS: readonly Command[] = [
  timerCreate,
  timerLs,
  timerShow,
  change("pause", "Pause an active timer"),
  change("resume", "Resume a paused timer (from now; it does not catch up)"),
  change("cancel", "Cancel a timer for good"),
];
