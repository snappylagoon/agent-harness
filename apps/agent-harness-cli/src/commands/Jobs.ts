import { JobState } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { inline, orNone, renderPairs, renderTable } from "../Format";
import { confirm } from "./Mcp";

const STATES: readonly string[] = JobState.options;

const jobsLs: Command = {
  path: ["jobs", "ls"],
  summary: "List the background tool calls (jobs) of a session, newest first",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("state", "list", `Only jobs in this state (repeatable: ${STATES.join(", ")})`, { value: "<state>" }),
    flag("limit", "number", "At most this many jobs", { value: "<n>" }),
  ],
  examples: ["agha jobs ls ses_123", "agha jobs ls ses_123 --state running --state lost --limit 20"],
  async run(ctx) {
    const states = ctx.flags.list("state");
    const bad = states.find((s) => !STATES.includes(s));
    if (bad !== undefined) {
      throw new UsageError(`--state ${bad}: one of ${STATES.join(", ")}`);
    }
    const limit = ctx.flags.number("limit");
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new UsageError("--limit is a whole number of 1 or more");
    }
    const page = await ctx.client.jobs.list({
      sessionId: ctx.args[0]!,
      ...(states.length === 0 ? {} : { states: states as never }),
      ...(limit === undefined ? {} : { limit }),
    });
    ctx.print(page, () =>
      orNone(renderTable(["id", "tool", "state", "started", "finished"], page.items.map((j) => [j.id, j.tool, j.state, j.startedAt, j.finishedAt ?? "-"])), page.items.length, "jobs"),
    );
  },
};

const jobsShow: Command = {
  path: ["jobs", "show"],
  summary: "One job: tool, state, times, delivery, output and error",
  usage: "<job-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha jobs show job_123"],
  async run(ctx) {
    const j = await ctx.client.jobs.get({ jobId: ctx.args[0]! });
    ctx.print(j, () =>
      renderPairs([
        ["id", j.id],
        ["session", j.sessionId],
        ["turn", j.turnId],
        ["call", j.callId],
        ["tool", j.tool],
        ["state", j.state],
        ["started", j.startedAt],
        ["finished", j.finishedAt],
        ["child session", j.childSessionId],
        ["delivery", j.delivery],
        ["delivered", j.deliveredAt],
        ["output", j.output === null ? null : inline(j.output, 200)],
        ["error", j.error === null ? null : inline(j.error, 200)],
      ]),
    );
  },
};

const jobsCancel: Command = {
  path: ["jobs", "cancel"],
  summary: "Cancel a running job (says so when it had ended already)",
  usage: "<job-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha jobs cancel job_123 --yes"],
  async run(ctx) {
    await confirm(ctx, `cancel job ${ctx.args[0]}?`, "not canceled");
    const result = await ctx.client.jobs.cancel({ jobId: ctx.args[0]! });
    ctx.print(result, () => (result.canceled ? `canceled ${result.job.id}` : `${result.job.id} had ended already (${result.job.state})`));
  },
};

export const JOB_COMMANDS: readonly Command[] = [jobsLs, jobsShow, jobsCancel];
