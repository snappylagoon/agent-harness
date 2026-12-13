import { flag } from "../Command";
import type { Command } from "../Command";
import { EXIT } from "../Exit";
import { orNone, renderTable, shorten } from "../Format";
import { OUT_FLAG, writeOutput } from "../Input";

const traceRead: Command = {
  path: ["trace", "read"],
  summary: "A turn's trace lines, one JSON per line as stored (to standard output, or --out)",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("attempt", "number", "Only this attempt (every span when absent)", { value: "<n>" }), flag("no-deltas", "boolean", "Leave out the streamed deltas"), OUT_FLAG],
  examples: ["agha trace read ses_1 trn_1", "agha trace read ses_1 trn_1 --attempt 0 --no-deltas --out trace.ndjson"],
  async run(ctx) {
    const attempt = ctx.flags.number("attempt");
    const lines = ctx.client.traces.turn.read({ sessionId: ctx.args[0]!, turnId: ctx.args[1]!, ...(attempt === undefined ? {} : { attempt }), ...(ctx.flags.bool("no-deltas") ? { includeDeltas: false } : {}) });
    let text = "";
    let count = 0;
    for await (const line of lines) {
      text += `${JSON.stringify(line)}\n`;
      count += 1;
    }
    const written = writeOutput(ctx.io, ctx.flags.string("out"), text);
    if (written !== null) {
      ctx.note(`wrote ${count} lines to ${written}`);
    }
  },
};

const traceShow: Command = {
  path: ["trace", "show"],
  summary: "The spans of a turn's trace: attempt, events, size, whether closed",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha trace show ses_1 trn_1"],
  async run(ctx) {
    const result = await ctx.client.traces.turn.get({ sessionId: ctx.args[0]!, turnId: ctx.args[1]! });
    ctx.print(result, () =>
      orNone(
        renderTable(["span", "attempt", "format", "events", "bytes", "started", "ended", "complete"], result.spans.map((s) => [s.id, s.attempt, s.format, s.eventCount, s.sizeBytes, s.startedAt, s.endedAt ?? "-", s.complete ? "yes" : "no"])),
        result.spans.length,
        "spans",
      ),
    );
  },
};

const traceSession: Command = {
  path: ["trace", "session"],
  summary: "A session explained from stored data: the tree of steps and the problems found (exit 1 when there are problems)",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha trace session ses_1"],
  async run(ctx) {
    const result = await ctx.client.traces.session.build({ sessionId: ctx.args[0]! });
    ctx.print(result, () => {
      type Node = (typeof result.nodes)[number];
      const children = new Map<string | null, Node[]>();
      const ids = new Set(result.nodes.map((n) => n.id));
      for (const node of result.nodes) {
        // a node whose parent is not in the list is a root
        const key = node.parentId !== null && ids.has(node.parentId) ? node.parentId : null;
        children.set(key, [...(children.get(key) ?? []), node]);
      }
      const lines: string[] = [];
      const walk = (parent: string | null, depth: number): void => {
        for (const node of children.get(parent) ?? []) {
          const took = node.durationMs === null ? "" : ` (${node.durationMs} ms)`;
          lines.push(`${"  ".repeat(depth)}${node.kind}: ${shorten(node.title, 80)}${took}`);
          walk(node.id, depth + 1);
        }
      };
      walk(null, 0);
      const tree = orNone(lines.join("\n"), lines.length, "trace nodes");
      const problems = result.problems.length === 0 ? "no problems" : `problems (${result.problems.length}):\n${result.problems.map((p) => `  ${shorten(typeof p === "string" ? p : JSON.stringify(p), 120)}`).join("\n")}`;
      return `${tree}\n\n${problems}`;
    });
    return result.problems.length > 0 ? EXIT.failure : EXIT.ok;
  },
};

/** The trace commands. */
export const TRACE_COMMANDS: readonly Command[] = [traceRead, traceShow, traceSession];
