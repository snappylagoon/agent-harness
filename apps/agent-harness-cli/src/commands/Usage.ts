import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";

// The dimensions `usage.report` groups by (its `group_by` enum, in wire spelling).
const GROUP_BY = ["none", "owner", "agent", "type", "trigger", "source", "harness", "label", "aspect", "operation"] as const;
type GroupBy = (typeof GROUP_BY)[number];

const FILTER_FLAGS = [
  flag("owner", "string", "Only this owner's sessions", { value: "<owner-id>" }),
  flag("agent", "string", "Only this agent", { value: "<agent-ref>" }),
  flag("type", "string", "Only this session type", { value: "<type>" }),
  flag("trigger", "string", "Only this trigger", { value: "<trigger>" }),
  flag("source", "string", "Only this source", { value: "<source>" }),
  flag("label", "list", "Only sessions with this label, k=v (repeatable)", { value: "<k=v>" }),
  flag("from", "string", "Started at or after this instant (ISO 8601)", { value: "<instant>" }),
  flag("to", "string", "Started before this instant (ISO 8601)", { value: "<instant>" }),
];

/** The filter both commands share, in SDK spelling; a label that is not k=v is a usage error. */
function filterOf(ctx: Context): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  const pairs: readonly (readonly [string, string])[] = [
    ["ownerId", "owner"],
    ["agentRef", "agent"],
    ["sessionType", "type"],
    ["trigger", "trigger"],
    ["source", "source"],
    ["startedFrom", "from"],
    ["startedTo", "to"],
  ];
  for (const [field, name] of pairs) {
    const value = ctx.flags.string(name);
    if (value !== undefined) {
      filter[field] = value;
    }
  }
  const labels: Record<string, string> = {};
  for (const text of ctx.flags.list("label")) {
    const at = text.indexOf("=");
    if (at < 1) {
      throw new UsageError(`--label takes k=v, got "${text}"`);
    }
    labels[text.slice(0, at)] = text.slice(at + 1);
  }
  if (Object.keys(labels).length > 0) {
    filter.labels = labels;
  }
  return filter;
}

const cost = (value: string | null): string => (value === null ? "-" : `$${value}`);

const usage: Command = {
  path: ["usage"],
  summary: "Turns, tokens and cost over the sessions you may view, optionally grouped",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [
    flag("by", "string", `Group by one of ${GROUP_BY.join(", ")}`, { value: "<dimension>" }),
    flag("label-key", "string", "With --by label: the label key to group by", { value: "<key>" }),
    ...FILTER_FLAGS,
  ],
  examples: ["agha usage", "agha usage --by agent --from 2026-12-01T00:00:00Z", "agha usage --by label --label-key team --owner u1"],
  async run(ctx) {
    const by = ctx.flags.string("by");
    if (by !== undefined && !(GROUP_BY as readonly string[]).includes(by)) {
      throw new UsageError(`--by is one of ${GROUP_BY.join(", ")}, got "${by}"`);
    }
    const labelKey = ctx.flags.string("label-key");
    if (labelKey !== undefined && by !== "label") {
      throw new UsageError("--label-key goes with --by label");
    }
    const filter = filterOf(ctx);
    const result = await ctx.client.usage.report({ ...filter, ...(by === undefined ? {} : { groupBy: by as GroupBy }), ...(labelKey === undefined ? {} : { labelKey }) });
    ctx.print(result, () => {
      const rows = result.rows;
      const priced = rows.filter((r) => r.costUsd !== null);
      const total = priced.reduce((sum, r) => sum + Number(r.costUsd), 0);
      const table = renderTable(
        ["key", "sessions", "turns", "input", "output", "cost", "unpriced"],
        rows.map((r) => [r.key ?? "(all)", r.sessions, r.turns, r.inputTokens, r.outputTokens, cost(r.costUsd), r.unpricedTurns]),
      );
      const totals = renderPairs([
        ["turns", rows.reduce((sum, r) => sum + r.turns, 0)],
        ["input tokens", rows.reduce((sum, r) => sum + r.inputTokens, 0)],
        ["output tokens", rows.reduce((sum, r) => sum + r.outputTokens, 0)],
        ["cost", priced.length === 0 ? "-" : `$${total.toFixed(6)}`],
        ["unpriced turns", rows.reduce((sum, r) => sum + r.unpricedTurns, 0)],
      ]);
      return `${orNone(table, rows.length, "usage")}\n\ntotals\n${totals}`;
    });
  },
};

const usageActive: Command = {
  path: ["usage", "active"],
  summary: "The turns not ended yet, by state",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: FILTER_FLAGS,
  examples: ["agha usage active", "agha usage active --agent default --label team=a"],
  async run(ctx) {
    const result = await ctx.client.usage.active(filterOf(ctx));
    ctx.print(result, () => {
      const states = Object.entries(result.byState ?? {});
      return `${orNone(renderTable(["state", "turns"], states.map(([state, count]) => [state, count])), states.length, "open turns")}\n\ntotal: ${result.total}`;
    });
  },
};

/** The usage commands. */
export const USAGE_COMMANDS: readonly Command[] = [usage, usageActive];
