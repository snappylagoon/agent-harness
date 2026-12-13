import { DOCUMENT_KINDS } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderPairs, renderTable, shorten } from "../Format";
import { IN_FLAG, OUT_FLAG, readInput, writeOutput } from "../Input";
import { NOTE_FLAG, versionCommands } from "./Versions";

const SCOPES: readonly string[] = ["user", "project"];
const SCOPE_FLAG = flag("scope", "string", "Where a new agent is written: user (the default) or project", { value: "<scope>" });

/** `--scope`, checked here so a typo never reaches the server. */
function scopeOf(ctx: Context): "user" | "project" | undefined {
  const scope = ctx.flags.string("scope");
  if (scope !== undefined && !SCOPES.includes(scope)) {
    throw new UsageError(`--scope is one of ${SCOPES.join(", ")}`);
  }
  return scope as "user" | "project" | undefined;
}

/** The definition of `--in`: YAML text, or (when it starts with `{`) a JSON object; exactly one of `yaml` and `definition`. */
async function sourceOf(ctx: Context): Promise<{ readonly yaml: string } | { readonly definition: Record<string, unknown> }> {
  const source = ctx.flags.string("in");
  if (source === undefined) {
    throw new UsageError("--in <file|-> is needed: the agent's YAML (or a JSON object)");
  }
  const text = await readInput(ctx.io, source);
  if (text.trim() === "") {
    throw new UsageError(`${source === "-" ? "standard input" : source} is empty`);
  }
  if (!text.trimStart().startsWith("{")) {
    return { yaml: text };
  }
  try {
    return { definition: JSON.parse(text) as Record<string, unknown> };
  } catch (error) {
    throw new UsageError(`${source === "-" ? "standard input" : source} is not valid JSON: ${(error as Error).message}`);
  }
}

const ls: Command = {
  path: ["agents", "ls"],
  summary: "The agents of the catalogue (shipped, user, project, bundle) with what each requires and what this host lacks",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha agents ls", "agha agents ls --json"],
  async run(ctx) {
    const page = await ctx.client.agents.list();
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["id", "origin", "model", "edit", "missing", "what"],
          page.items.map((a) => [a.id, a.origin, a.model, a.canEdit ? "yes" : "no", a.missing.skills.length + a.missing.mcp.length + a.missing.tools.length, shorten(a.description, 50)]),
        ),
        page.items.length,
        "agents",
      ),
    );
  },
};

const show: Command = {
  path: ["agents", "show"],
  summary: "One agent in full: what it requires, what is missing here, and its YAML",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha agents show researcher"],
  async run(ctx) {
    const { agent } = await ctx.client.agents.get({ agentId: ctx.args[0]! });
    ctx.print({ agent }, () =>
      [
        renderPairs([
          ["id", agent.id],
          ["name", agent.name],
          ["origin", agent.origin],
          ["editable", agent.canEdit],
          ["revision", agent.revision],
          ["model", agent.model],
          ["description", agent.description],
          ["requires", `${agent.requires.skills.length} skills, ${agent.requires.mcp.length} mcp servers, ${agent.requires.tools.length} tools`],
          ["missing skills", agent.missing.skills.join(", ") || null],
          ["missing mcp", agent.missing.mcp.join(", ") || null],
          ["missing tools", agent.missing.tools.join(", ") || null],
        ]),
        "",
        agent.yaml.trimEnd(),
      ].join("\n"),
    );
  },
};

const save: Command = {
  path: ["agents", "save"],
  summary: "Write a user or project agent from YAML (or a JSON definition); with --id, update that agent",
  usage: "--in <file|->",
  min: 0,
  max: 0,
  client: true,
  flags: [IN_FLAG, SCOPE_FLAG, flag("id", "string", "The catalogue id of the agent being updated; left out, a new agent is made", { value: "<agent-id>" }), NOTE_FLAG, flag("expected-revision", "string", "The revision you read; another revision on disk is refused (version_conflict)", { value: "<hash>" })],
  examples: ["agha agents save --in researcher.agent.yaml", "agha agents save --in researcher.agent.yaml --id researcher --note \"tighter\" --expected-revision abc123def456", "agha agents save --in - --id researcher < researcher.agent.yaml"],
  async run(ctx) {
    const body = await sourceOf(ctx);
    const id = ctx.flags.string("id");
    const scope = scopeOf(ctx);
    const note = ctx.flags.string("note");
    const expectedRevision = ctx.flags.string("expected-revision");
    const saved = await ctx.client.agents.save({
      ...body,
      ...(id === undefined ? {} : { agentId: id }),
      ...(scope === undefined ? {} : { scope }),
      ...(note === undefined ? {} : { note }),
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    });
    const { agent } = saved;
    ctx.print(saved, () => `saved ${agent.id} (${agent.origin}, revision ${agent.revision}${saved.version == null ? "" : `, version ${saved.version}`})`);
  },
};

const rm: Command = {
  path: ["agents", "rm"],
  summary: "Remove the file of a user or project agent (sessions bound to it keep their snapshot)",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha agents rm researcher --yes"],
  async run(ctx) {
    const agentId = ctx.args[0]!;
    if (!ctx.flags.bool("yes")) {
      const answer = await ctx.io.readLine(`remove agent ${agentId}? [y/N] `);
      if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
        throw new UsageError("not removed: pass --yes, or answer y");
      }
    }
    const result = await ctx.client.agents.delete({ agentId });
    ctx.print(result, () => `removed ${agentId}`);
  },
};

const importCommand: Command = {
  path: ["agents", "import"],
  summary: "Check an agent file and say what it requires and lacks here; it is written only with --save",
  usage: "--in <file|->",
  min: 0,
  max: 0,
  client: true,
  flags: [IN_FLAG, SCOPE_FLAG, flag("save", "boolean", "Write the agent when it is valid (a name already taken is refused)")],
  examples: ["agha agents import --in shared.agent.yaml", "agha agents import --in shared.agent.yaml --save --scope project"],
  async run(ctx) {
    const body = await sourceOf(ctx);
    const scope = scopeOf(ctx);
    const result = await ctx.client.agents.import({ ...body, ...(ctx.flags.bool("save") ? { save: true } : {}), ...(scope === undefined ? {} : { scope }) });
    ctx.print(result, () => {
      if (!result.valid) {
        return ["not valid:", ...result.errors.map((e) => `  ${e.path === "" ? "(file)" : e.path}: ${e.message}`)].join("\n");
      }
      const p = result.preview!;
      return renderPairs([
        ["name", p.name],
        ["revision", p.revision],
        ["model", p.model],
        ["exists", result.exists],
        ["missing skills", p.missing.skills.join(", ") || null],
        ["missing mcp", p.missing.mcp.join(", ") || null],
        ["missing tools", p.missing.tools.join(", ") || null],
        ["saved", result.saved === null ? "no (pass --save)" : result.saved.id],
      ]);
    });
  },
};

const exportCommand: Command = {
  path: ["agents", "export"],
  summary: "The YAML of an agent, to share (secrets become placeholders; no command, address or path)",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [OUT_FLAG, flag("include-skills", "boolean", "Write the skills the agent names by reference inline")],
  examples: ["agha agents export researcher --out researcher.agent.yaml", "agha agents export researcher --include-skills"],
  async run(ctx) {
    const result = await ctx.client.agents.export({ agentId: ctx.args[0]!, ...(ctx.flags.bool("include-skills") ? { includeSkills: true } : {}) });
    for (const o of result.omitted) {
      ctx.note(`skill ${o.name} stayed a reference: ${o.reason}`);
    }
    const out = ctx.flags.string("out");
    if (out !== undefined) {
      writeOutput(ctx.io, out, result.yaml);
    }
    ctx.print(result, () => (out === undefined ? result.yaml.trimEnd() : `wrote ${out} (${result.fileName}${result.inlined.length > 0 ? `, inlined: ${result.inlined.join(", ")}` : ""})`));
  },
};

export const AGENT_COMMANDS: readonly Command[] = [ls, show, save, rm, importCommand, exportCommand, ...versionCommands(["agents"], DOCUMENT_KINDS[0], "agent", { alias: "versions" })];
