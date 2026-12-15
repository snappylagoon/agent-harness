import { DOCUMENT_KINDS } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderPairs, renderTable, shorten } from "../Format";
import { OUT_FLAG, writeOutput } from "../Input";
import { versionCommands } from "./Versions";

const ls: Command = {
  path: ["skills", "ls"],
  summary: "The skills mounted: name, loading, the plugin and the inputs",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha skills ls"],
  async run(ctx) {
    const page = await ctx.client.skills.list();
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["name", "origin", "editable", "loading", "plugin", "inputs", "refs", "broken", "what"],
          page.items.map((s) => [s.name, s.origin, s.editable ? "yes" : "no", s.loading, s.plugin, s.inputs.map((i) => i.name).join(",") || null, s.referenceCount, s.brokenCount, shorten(s.description, 60)]),
        ),
        page.items.length,
        "skills",
      ),
    );
  },
};

const show: Command = {
  path: ["skills", "show"],
  summary: "One skill in full: how it is called, its inputs, the tools it names and its instructions",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha skills show code-review"],
  async run(ctx) {
    const { skill } = await ctx.client.skills.get({ name: ctx.args[0]! });
    const references = [
      ...skill.references.tools.map((r) => [`tool ${r.name}`, r.source, r.status] as const),
      ...skill.references.mcpServers.map((r) => [`mcp server ${r.id}`, r.source, r.status] as const),
    ];
    ctx.print({ skill }, () =>
      [
        renderPairs([
          ["name", skill.name],
          ["description", skill.description],
          ["loading", skill.loading],
          ["plugin", skill.plugin],
          ["user invocable", skill.userInvocable],
          ["inputs", skill.inputs.map((i) => i.name).join(", ") || null],
          ["allowed tools", skill.allowedTools.join(", ") || null],
        ]),
        "",
        references.length === 0 ? "references: none" : renderTable(["reference", "source", "status"], references.map((r) => [...r])),
        "",
        skill.body.trimEnd(),
      ].join("\n"),
    );
  },
};

const exportCommand: Command = {
  path: ["skills", "export"],
  summary: "A skill to share: a zip of its folder (use --out, a zip never goes to a terminal) or the inline YAML for an agent file",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [OUT_FLAG, flag("format", "string", "zip (the default) or inline", { value: "<format>" })],
  examples: ["agha skills export code-review --out code-review.zip", "agha skills export code-review --format inline"],
  async run(ctx) {
    const format = ctx.flags.string("format");
    if (format !== undefined && format !== "zip" && format !== "inline") {
      throw new UsageError("--format is zip or inline");
    }
    const result = await ctx.client.skills.export({ name: ctx.args[0]!, ...(format === undefined ? {} : { format }) });
    const out = ctx.flags.string("out");
    // --json without --out prints the result (the zip stays base64 in `data`); anything else writes the payload.
    if (out !== undefined || !ctx.json) {
      const payload = result.text ?? new Uint8Array(Buffer.from(result.data ?? "", "base64"));
      if (writeOutput(ctx.io, out, payload) === null) {
        return;
      }
    }
    ctx.print(result, () => `wrote ${out} (${result.fileName})`);
  },
};

export const SKILL_COMMANDS: readonly Command[] = [ls, show, exportCommand, ...versionCommands(["skills"], DOCUMENT_KINDS[2], "skill")];
