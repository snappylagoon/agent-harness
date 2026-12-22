import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderTable } from "../Format";

const ls: Command = {
  path: ["commands", "ls"],
  summary: "The commands (/name) and whether each is on; with a session id, what that session offers and you may run",
  usage: "[session-id]",
  min: 0,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha commands ls", "agha commands ls ses_1"],
  async run(ctx) {
    const sessionId = ctx.args[0];
    const page = await ctx.client.commands.list(sessionId === undefined ? {} : { sessionId });
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["command", "kind", "from", "state", "what"],
          page.items.map((c) => [`/${c.name}${c.argumentHint === "" ? "" : ` ${c.argumentHint}`}`, c.kind, c.origin, c.enabled ? (c.allowed ? "on" : "not allowed") : `off (${c.disabledReason})`, c.description]),
        ),
        page.items.length,
        "commands",
      ),
    );
  },
};

const run: Command = {
  path: ["commands", "run"],
  summary: "Run a command in a session: an action runs with your rights, a client command is only named",
  usage: "<session-id> </name> [arguments...]",
  min: 2,
  max: Infinity,
  client: true,
  flags: [flag("confirm", "boolean", "Confirm a command that asks for it (delete, forget, archive)")],
  examples: ['agha commands run ses_1 /rename "Quarterly review"', "agha commands run ses_1 /archive --confirm"],
  async run(ctx) {
    const [sessionId, command, ...rest] = ctx.args;
    const result = await ctx.client.commands.run({ sessionId: sessionId!, command: command!, arguments: rest.join(" "), confirmed: ctx.flags.bool("confirm") });
    ctx.print(result, () => {
      switch (result.kind) {
        case "action":
          return `${result.ok ? "" : "refused: "}${result.message}`;
        case "client":
          return `/${result.command} is done by the app (${result.clientAction})`;
      }
    });
  },
};

export const COMMAND_COMMANDS: readonly Command[] = [ls, run];
