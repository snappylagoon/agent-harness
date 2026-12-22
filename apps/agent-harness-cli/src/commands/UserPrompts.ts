import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";
import { IN_FLAG, OUT_FLAG, readInput, writeOutput } from "../Input";

async function fileText(ctx: Context): Promise<string> {
  const source = ctx.flags.string("in");
  if (source === undefined) {
    throw new UsageError("--in <file|-> is needed: the prompt file (front matter and template)");
  }
  const text = await readInput(ctx.io, source);
  if (text.trim() === "") {
    throw new UsageError(`${source === "-" ? "standard input" : source} is empty`);
  }
  return text;
}

const ls: Command = {
  path: ["user-prompts", "ls"],
  summary: "The reusable user prompts (!name), where each comes from, and whether each is on",
  usage: "[session-id]",
  min: 0,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha user-prompts ls", "agha user-prompts ls ses_1"],
  async run(ctx) {
    const sessionId = ctx.args[0];
    const page = await ctx.client.userPrompts.list(sessionId === undefined ? {} : { sessionId });
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["prompt", "from", "state", "what"],
          page.items.map((p) => [`!${p.name}${p.argumentHint === "" ? "" : ` ${p.argumentHint}`}`, p.origin, p.enabled ? "on" : `off (${p.disabledReason})`, p.description]),
        ),
        page.items.length,
        "user prompts",
      ),
    );
  },
};

const show: Command = {
  path: ["user-prompts", "show"],
  summary: "One reusable user prompt in full: its arguments, its template and whether you may edit it",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha user-prompts show review"],
  async run(ctx) {
    const { prompt: p } = await ctx.client.userPrompts.get({ promptId: ctx.args[0]! });
    ctx.print({ prompt: p }, () =>
      [
        renderPairs([
          ["id", p.id],
          ["name", `!${p.name}${p.argumentHint === "" ? "" : ` ${p.argumentHint}`}`],
          ["description", p.description],
          ["origin", p.origin],
          ["editable", p.canEdit],
          ["state", p.enabled ? "on" : `off (${p.disabledReason})`],
        ]),
        ...(p.template === "" ? [] : ["", p.template.trimEnd()]),
      ].join("\n"),
    );
  },
};

const save: Command = {
  path: ["user-prompts", "save"],
  summary: "Write a reusable user prompt from its whole file (front matter and template); with --id, update that prompt",
  usage: "--in <file|->",
  min: 0,
  max: 0,
  client: true,
  flags: [IN_FLAG, flag("id", "string", "The prompt being updated; left out, a new prompt is made", { value: "<prompt-id>" })],
  examples: ["agha user-prompts save --in review.md", "agha user-prompts save --in - --id review < review.md"],
  async run(ctx) {
    const text = await fileText(ctx);
    const id = ctx.flags.string("id");
    const { prompt } = await ctx.client.userPrompts.save({ text, ...(id === undefined ? {} : { promptId: id }) });
    ctx.print({ prompt }, () => `saved !${prompt.name} (${prompt.id})`);
  },
};

const rm: Command = {
  path: ["user-prompts", "rm"],
  summary: "Remove the file of a prompt of your user folder",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha user-prompts rm review --yes"],
  async run(ctx) {
    const promptId = ctx.args[0]!;
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`remove prompt ${promptId}? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not removed: pass --yes, or answer y");
      }
    }
    const result = await ctx.client.userPrompts.delete({ promptId });
    ctx.print(result, () => `removed ${promptId}`);
  },
};

const importPrompt: Command = {
  path: ["user-prompts", "import"],
  summary: "Check a prompt file and say whether its name is taken; it is written only with --save",
  usage: "--in <file|->",
  min: 0,
  max: 0,
  client: true,
  flags: [IN_FLAG, flag("save", "boolean", "Write the prompt when it is valid (a name already taken is refused)")],
  examples: ["agha user-prompts import --in review.md", "agha user-prompts import --in review.md --save"],
  async run(ctx) {
    const text = await fileText(ctx);
    const result = await ctx.client.userPrompts.import({ text, ...(ctx.flags.bool("save") ? { save: true } : {}) });
    ctx.print(result, () => {
      if (!result.valid) {
        return ["not valid:", ...result.errors.map((e) => `  ${e.path === "" ? "(file)" : e.path}: ${e.message}`)].join("\n");
      }
      const p = result.preview!;
      return renderPairs([
        ["name", `!${p.name}${p.argumentHint === "" ? "" : ` ${p.argumentHint}`}`],
        ["description", p.description],
        ["exists", result.exists],
        ["saved", result.saved === null ? "no (pass --save)" : result.saved.id],
      ]);
    });
  },
};

const exportPrompt: Command = {
  path: ["user-prompts", "export"],
  summary: "The file text of a reusable user prompt, to share",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [OUT_FLAG],
  examples: ["agha user-prompts export review --out review.md"],
  async run(ctx) {
    const result = await ctx.client.userPrompts.export({ promptId: ctx.args[0]! });
    const out = ctx.flags.string("out");
    if (out !== undefined) {
      writeOutput(ctx.io, out, result.text);
    }
    ctx.print(result, () => (out === undefined ? result.text.trimEnd() : `wrote ${out} (${result.fileName})`));
  },
};

export const USER_PROMPT_COMMANDS: readonly Command[] = [ls, show, save, rm, importPrompt, exportPrompt];
