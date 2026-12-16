import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderTable, shorten } from "../Format";
import { confirm } from "./Mcp";

const YES = flag("yes", "boolean", "Do not ask", { short: "y" });

const ls: Command = {
  path: ["tool-groups", "ls"],
  summary: "The tool groups (derived: by what a tool is for and one per MCP server; and your own) with how many tools each resolves to now",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("session", "string", "Count what is enabled in this session", { value: "<session-id>" })],
  examples: ["agha tool-groups ls", "agha tool-groups ls --session ses_1"],
  async run(ctx) {
    const sessionId = ctx.flags.string("session");
    const page = await ctx.client.toolGroups.list(sessionId === undefined ? {} : { sessionId });
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["id", "name", "kind", "tools", "enabled", "tokens", "members"],
          page.items.map((g) => [g.id, g.name, g.kind, g.memberCount, g.enabledCount, g.tokens, shorten(g.members.join(" "), 50)]),
        ),
        page.items.length,
        "tool groups",
      ),
    );
  },
};

const put: Command = {
  path: ["tool-groups", "put"],
  summary: "Admin: create or replace a custom group of tools (members are tool names or patterns such as browser_*)",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("member", "list", "A tool name or a pattern (repeat the flag for each)", { value: "<name-or-pattern>" }),
    flag("description", "string", "What the group is for", { value: "<text>" }),
    flag("id", "string", "The group to replace (a rename keeps its id); default: the slug of the name", { value: "<group-id>" }),
  ],
  examples: ['agha tool-groups put "Browsing" --member "browser_*" --member web_fetch'],
  async run(ctx) {
    const groupId = ctx.flags.string("id");
    const description = ctx.flags.string("description");
    const { group } = await ctx.client.toolGroups.put({
      ...(groupId === undefined ? {} : { groupId }),
      name: ctx.args[0]!,
      ...(description === undefined ? {} : { description }),
      members: ctx.flags.list("member"),
    });
    ctx.print({ group }, () => `saved ${group.id}  ${group.name} (${group.memberCount} tool(s) now)`);
  },
};

const rm: Command = {
  path: ["tool-groups", "rm"],
  summary: "Admin: remove a custom group (the tools it named are untouched)",
  usage: "<group-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [YES],
  examples: ["agha tool-groups rm browsing --yes"],
  async run(ctx) {
    await confirm(ctx, `remove tool group ${ctx.args[0]}?`, "not removed");
    const result = await ctx.client.toolGroups.delete({ groupId: ctx.args[0]! });
    ctx.print(result, () => (result.removed ? `removed ${ctx.args[0]}` : "nothing removed"));
  },
};

export const TOOL_GROUP_COMMANDS: readonly Command[] = [ls, put, rm];
