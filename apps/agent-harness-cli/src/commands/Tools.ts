import { flag } from "../Command";
import type { Command } from "../Command";
import { inline, orNone, renderPairs, renderTable, shorten } from "../Format";

const ls: Command = {
  path: ["tools", "ls"],
  summary: "The tools mounted, and with --session which are enabled there",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("session", "string", "Show what is enabled in this session", { value: "<session-id>" })],
  examples: ["agha tools ls", "agha tools ls --session ses_1"],
  async run(ctx) {
    const sessionId = ctx.flags.string("session");
    const page = await ctx.client.tools.list(sessionId === undefined ? {} : { sessionId });
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["name", "access", "enabled", "server", "plugin", "tokens", "what"],
          page.items.map((t) => [t.name, t.access, t.enabled ? "yes" : "no", t.server, t.plugin, t.tokens, shorten(t.description, 50)]),
        ),
        page.items.length,
        "tools",
      ),
    );
  },
};

const show: Command = {
  path: ["tools", "show"],
  summary: "One tool in full: its access and the JSON Schemas of its input and result",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha tools show session_search"],
  async run(ctx) {
    const { tool } = await ctx.client.tools.get({ name: ctx.args[0]! });
    ctx.print({ tool }, () =>
      renderPairs([
        ["name", tool.name],
        ["description", tool.description],
        ["access", tool.access],
        ["enabled", tool.enabled],
        ["server", tool.server],
        ["plugin", tool.plugin],
        ["workspace", tool.workspace],
        ["tokens", tool.tokens],
        ["input schema", inline(tool.inputSchema, 400)],
        ["output schema", tool.outputSchema === null ? null : inline(tool.outputSchema, 400)],
      ]),
    );
  },
};

export const TOOL_COMMANDS: readonly Command[] = [ls, show];
