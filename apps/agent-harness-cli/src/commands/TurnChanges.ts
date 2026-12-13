import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderTable } from "../Format";
import { confirm } from "./Mcp";

// What each turn of a session changed in its working folder, the diff of a turn, and its undo (`sessions.turn_changes.*`).

/** The line a person reads when the host keeps no snapshots. */
const offLine = (off: { readonly off: string }): string => `no turn changes: ${off.off}`;

const MARK = { same: " ", removed: "-", added: "+" } as const;

const ls: Command = {
  path: ["sessions", "turn-changes", "ls"],
  summary: "What each turn changed in the session's working folder (files, lines added and removed)",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha sessions turn-changes ls ses_123"],
  async run(ctx) {
    const result = await ctx.client.sessions.turnChanges.list({ sessionId: ctx.args[0]! });
    ctx.print(result, () => ("off" in result ? offLine(result) : orNone(renderTable(["turn", "files", "added", "removed"], result.turns.map((turn) => [turn.turnId, turn.files.length, turn.added, turn.removed])), result.turns.length, "turn changes")));
  },
};

const diff: Command = {
  path: ["sessions", "turn-changes", "diff"],
  summary: "The unified diff of one turn, of one file or all of them",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("path", "string", "Only this file of the turn", { value: "<path>" })],
  examples: ["agha sessions turn-changes diff ses_123 trn_1", "agha sessions turn-changes diff ses_123 trn_1 --path src/a.ts"],
  async run(ctx) {
    const path = ctx.flags.string("path");
    const result = await ctx.client.sessions.turnChanges.diff({ sessionId: ctx.args[0]!, turnId: ctx.args[1]!, ...(path === undefined ? {} : { path }) });
    ctx.print(result, () =>
      "off" in result
        ? offLine(result)
        : orNone(
            result.files.map((file) => [`--- ${file.status} ${file.path}`, ...(file.binary ? ["(binary)"] : file.hunks.flatMap((hunk) => [hunk.header, ...hunk.lines.map((line) => `${MARK[line.kind]}${line.text}`)]))].join("\n")).join("\n"),
            result.files.length,
            "changed files",
          ),
    );
  },
};

const undo: Command = {
  path: ["sessions", "turn-changes", "undo"],
  summary: "Put the files of a turn back (all or nothing; refused when a file changed since)",
  usage: "<session-id> <turn-id>",
  min: 2,
  max: 2,
  client: true,
  flags: [flag("after", "boolean", "Undo this turn and every turn after it"), flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha sessions turn-changes undo ses_123 trn_1 --yes", "agha sessions turn-changes undo ses_123 trn_1 --after --yes"],
  async run(ctx) {
    await confirm(ctx, `put the files of turn ${ctx.args[1]}${ctx.flags.bool("after") ? " and every later turn" : ""} back?`, "not undone");
    const result = await ctx.client.sessions.turnChanges.undo({ sessionId: ctx.args[0]!, turnId: ctx.args[1]!, ...(ctx.flags.bool("after") ? { after: true } : {}) });
    ctx.print(result, () => ("off" in result ? offLine(result) : `undone ${result.undone.length} file(s)${result.undone.map((file) => `\n${file.status} ${file.path}`).join("")}`));
  },
};

export const TURN_CHANGES_COMMANDS: readonly Command[] = [ls, diff, undo];
