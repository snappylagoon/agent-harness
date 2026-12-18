import { DOCUMENT_KINDS } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";
import { IN_FLAG, OUT_FLAG, readInput, writeOutput } from "../Input";
import { NOTE_FLAG, versionCommands } from "./Versions";

type Detail = { readonly id: string; readonly overridden: boolean; readonly refused: string | null; readonly current: { readonly description: string; readonly parameters: readonly { readonly name: string }[] } };

const describe = (d: Detail): string =>
  renderPairs([
    ["id", d.id],
    ["description", d.current.description],
    ["parameters", d.current.parameters.map((p) => p.name).join(", ") || "(none)"],
    ["source", d.overridden ? "file in the prompts folder" : "built-in"],
    ["refused", d.refused],
  ]);

const ls: Command = {
  path: ["prompts", "ls"],
  summary: "The operation prompts you may replace, and whether a file replaces each (or is refused)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha prompts ls"],
  async run(ctx) {
    const page = await ctx.client.prompts.list({});
    ctx.print(page, () =>
      orNone(
        renderTable(["prompt", "state", "what"], page.items.map((p) => [p.id, p.refused !== null ? `refused: ${p.refused}` : p.overridden ? "overridden" : "built-in", p.description])),
        page.items.length,
        "prompts",
      ),
    );
  },
};

const show: Command = {
  path: ["prompts", "show"],
  summary: "One prompt: what runs now and the file text; with --text or --out only the file text, to edit and send back with `prompts set`",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("text", "boolean", "Print only the file text (front matter and body)"), OUT_FLAG],
  examples: ["agha prompts show op_summarize", "agha prompts show op_summarize --out op_summarize.md"],
  async run(ctx) {
    const detail = await ctx.client.prompts.get({ id: ctx.args[0]! });
    const out = ctx.flags.string("out");
    if (out !== undefined || ctx.flags.bool("text")) {
      const written = writeOutput(ctx.io, out, detail.fileText.endsWith("\n") ? detail.fileText : `${detail.fileText}\n`);
      if (written !== null) {
        ctx.note(`wrote ${written}`);
      }
      return;
    }
    ctx.print(detail, () => `${describe(detail)}\n\n${detail.fileText}`);
  },
};

const set: Command = {
  path: ["prompts", "set"],
  summary: "Replace a prompt with a file (the whole text, front matter and body); a refused text writes nothing and says why",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [IN_FLAG, NOTE_FLAG, flag("expected-revision", "string", "The content hash you read; another hash on disk is refused (version_conflict)", { value: "<hash>" })],
  examples: ["agha prompts set op_summarize --in op_summarize.md", "cat op_summarize.md | agha prompts set op_summarize --in -"],
  async run(ctx) {
    const source = ctx.flags.string("in");
    if (source === undefined) {
      throw new UsageError("pass the whole file with --in <file|->");
    }
    const text = await readInput(ctx.io, source);
    if (text.trim() === "") {
      throw new UsageError("the input is empty: nothing to set");
    }
    // A refused text is an error of the server (prompt_invalid) whose message says why: the top-level handler prints it and exits non-zero.
    const note = ctx.flags.string("note");
    const expectedRevision = ctx.flags.string("expected-revision");
    const detail = await ctx.client.prompts.set({ id: ctx.args[0]!, text, ...(note === undefined ? {} : { note }), ...(expectedRevision === undefined ? {} : { expectedRevision }) });
    ctx.print(detail, () => `set ${detail.id}\n${describe(detail)}`);
  },
};

const reset: Command = {
  path: ["prompts", "reset"],
  summary: "Remove the override file of a prompt, so the built-in runs again",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha prompts reset op_summarize --yes"],
  async run(ctx) {
    const id = ctx.args[0]!;
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`reset prompt ${id} to the built-in? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not reset: pass --yes, or answer y");
      }
    }
    const detail = await ctx.client.prompts.reset({ id });
    ctx.print(detail, () => `reset ${detail.id}: the built-in runs`);
  },
};

export const PROMPT_COMMANDS: readonly Command[] = [ls, show, set, reset, ...versionCommands(["prompts"], DOCUMENT_KINDS[1], "prompt", { allowBuiltin: true })];
