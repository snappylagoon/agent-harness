import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { renderPairs } from "../Format";

const drain: Command = {
  path: ["admin", "drain"],
  summary: "Extract attached documents and embed what is queued, once, now (needs admin:operator)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha admin drain"],
  async run(ctx) {
    const outcome = await ctx.client.admin.drain({});
    ctx.print(outcome, () =>
      outcome === null
        ? "nothing to do: the host has neither an embedding nor extractors"
        : renderPairs([
            ["claimed", outcome.claimed],
            ["embedded", outcome.embedded],
            ["failed", outcome.failed],
            ["given up", outcome.givenUp],
            ["calls", outcome.calls],
            ["vectors", outcome.vectors],
            ["skipped", outcome.skipped],
            ["resolved", outcome.resolved],
          ]),
    );
  },
};

const filesCollect: Command = {
  path: ["admin", "files", "collect"],
  summary: "Delete the file blobs no live file references, once, now (needs admin:operator)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("limit", "number", "Blobs a pass takes (default 100)", { value: "<n>" })],
  examples: ["agha admin files collect --limit 500"],
  async run(ctx) {
    const limit = ctx.flags.number("limit");
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new UsageError("--limit is a whole number of 1 or more");
    }
    const r = await ctx.client.admin.files.collect(limit === undefined ? {} : { limit });
    ctx.print(r, () =>
      renderPairs([
        ["examined", r.examined],
        ["released", r.released],
        ["kept", r.kept],
        ["rows purged", r.rowsPurged],
        ["failed", r.failed],
      ]),
    );
  },
};

const hostDrain: Command = {
  path: ["host", "drain"],
  summary: "Get the host ready to stop: refuse new turns, let running ones end or wait, cancel the rest after the timeout (needs admin:operator)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [
    flag("timeout", "number", "Seconds running turns may take (default 30)", { value: "<seconds>" }),
    flag("no-cancel", "boolean", "Leave what still runs after the timeout (default: cancel it)"),
    flag("restart", "boolean", "The host is about to be replaced: publish host.restarting first"),
  ],
  examples: ["agha host drain", "agha host drain --timeout 60 --restart"],
  async run(ctx) {
    const timeout = ctx.flags.number("timeout");
    if (timeout !== undefined && (!Number.isInteger(timeout) || timeout < 0)) {
      throw new UsageError("--timeout is a whole number of seconds, 0 or more");
    }
    const r = await ctx.client.host.drain({
      ...(timeout === undefined ? {} : { timeoutSeconds: timeout }),
      cancelAfterTimeout: !ctx.flags.bool("no-cancel"),
      restart: ctx.flags.bool("restart"),
    });
    ctx.print(r, () =>
      renderPairs([
        ["turns ended", r.turnsEnded],
        ["turns waiting", r.turnsWaiting],
        ["turns cancelled", r.turnsCancelled],
        ["delegates cancelled", r.delegatesCancelled],
        ["jobs cancelled", r.jobsCancelled],
        ["errors", r.errors.length],
      ]),
    );
  },
};

// `admin shutdown` is not built: the SDK has no method for POST /api/v1/harness/shutdown (a route outside the method catalogue).
export const ADMIN_COMMANDS: readonly Command[] = [drain, filesCollect, hostDrain];
