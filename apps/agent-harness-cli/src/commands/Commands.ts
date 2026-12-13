import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";
import { IN_FLAG, OUT_FLAG, readInput, writeOutput } from "../Input";

/** The whole command file of `--in` (front matter and template). */
async function fileText(ctx: Context): Promise<string> {
  const source = ctx.flags.string("in");
  if (source === undefined) {
    throw new UsageError("--in <file|-> is needed: the command file (front matter and template)");
  }
  const text = await readInput(ctx.io, source);
  if (text.trim() === "") {
    throw new UsageError(`${source === "-" ? "standard input" : source} is empty`);
  }
  return text;
}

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
  summary: "Run a command in a session: a prompt is sent, an action runs with your rights, a client command is only named",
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
        case "prompt":
          return renderPairs([
            ["sent", result.text],
            ["turn", result.turn?.id ?? "(queued)"],
          ]);
        case "action":
          return `${result.ok ? "" : "refused: "}${result.message}`;
        case "client":
          return `/${result.command} is done by the app (${result.clientAction})`;
      }
    });
  },
};

const show: Command = {
  path: ["commands", "show"],
  summary: "One command in full: how it runs, its arguments, its template and whether you may edit it",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha commands show review"],
  async run(ctx) {
    const { command: c } = await ctx.client.commands.get({ commandId: ctx.args[0]! });
    ctx.print({ command: c }, () =>
      [
        renderPairs([
          ["id", c.id],
          ["name", `/${c.name}${c.argumentHint === "" ? "" : ` ${c.argumentHint}`}`],
          ["description", c.description],
          ["kind", c.kind],
          ["origin", c.origin],
          ["editable", c.canEdit],
          ["state", c.enabled ? (c.allowed ? "on" : "not allowed") : `off (${c.disabledReason})`],
          ["requires", c.requires],
          ["asks first", c.confirm],
        ]),
        ...(c.template === "" ? [] : ["", c.template.trimEnd()]),
      ].join("\n"),
    );
  },
};

const save: Command = {
  path: ["commands", "save"],
  summary: "Write a user prompt command from its whole file (front matter and template); with --id, update that command",
  usage: "--in <file|->",
  min: 0,
  max: 0,
  client: true,
  flags: [IN_FLAG, flag("id", "string", "The command being updated; left out, a new command is made", { value: "<command-id>" })],
  examples: ["agha commands save --in review.md", "agha commands save --in - --id review < review.md"],
  async run(ctx) {
    const text = await fileText(ctx);
    const id = ctx.flags.string("id");
    const { command } = await ctx.client.commands.save({ text, ...(id === undefined ? {} : { commandId: id }) });
    ctx.print({ command }, () => `saved /${command.name} (${command.id})`);
  },
};

const rm: Command = {
  path: ["commands", "rm"],
  summary: "Remove the file of a command of your user folder",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha commands rm review --yes"],
  async run(ctx) {
    const commandId = ctx.args[0]!;
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`remove command ${commandId}? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not removed: pass --yes, or answer y");
      }
    }
    const result = await ctx.client.commands.delete({ commandId });
    ctx.print(result, () => `removed ${commandId}`);
  },
};

const importCommand: Command = {
  path: ["commands", "import"],
  summary: "Check a command file and say whether its name is taken; it is written only with --save",
  usage: "--in <file|->",
  min: 0,
  max: 0,
  client: true,
  flags: [IN_FLAG, flag("save", "boolean", "Write the command when it is valid (a name already taken is refused)")],
  examples: ["agha commands import --in review.md", "agha commands import --in review.md --save"],
  async run(ctx) {
    const text = await fileText(ctx);
    const result = await ctx.client.commands.import({ text, ...(ctx.flags.bool("save") ? { save: true } : {}) });
    ctx.print(result, () => {
      if (!result.valid) {
        return ["not valid:", ...result.errors.map((e) => `  ${e.path === "" ? "(file)" : e.path}: ${e.message}`)].join("\n");
      }
      const p = result.preview!;
      return renderPairs([
        ["name", `/${p.name}${p.argumentHint === "" ? "" : ` ${p.argumentHint}`}`],
        ["description", p.description],
        ["exists", result.exists],
        ["saved", result.saved === null ? "no (pass --save)" : result.saved.id],
      ]);
    });
  },
};

const exportCommand: Command = {
  path: ["commands", "export"],
  summary: "The file text of a prompt command, to share",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [OUT_FLAG],
  examples: ["agha commands export review --out review.md"],
  async run(ctx) {
    const result = await ctx.client.commands.export({ commandId: ctx.args[0]! });
    const out = ctx.flags.string("out");
    if (out !== undefined) {
      writeOutput(ctx.io, out, result.text);
    }
    ctx.print(result, () => (out === undefined ? result.text.trimEnd() : `wrote ${out} (${result.fileName})`));
  },
};

export const COMMAND_COMMANDS: readonly Command[] = [ls, run, show, save, rm, importCommand, exportCommand];
