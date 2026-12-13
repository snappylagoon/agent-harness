import type { Command } from "../Command";
import { orNone, renderTable } from "../Format";

const ls: Command = {
  path: ["plugins", "ls"],
  summary: "The plugins mounted: module, the registries they fill, version and status",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha plugins ls"],
  async run(ctx) {
    const page = await ctx.client.plugins.list();
    ctx.print(page, () => orNone(renderTable(["id", "module", "status", "version", "registries"], page.items.map((p) => [p.id, p.module, p.status, p.version, p.registries.join(",")])), page.items.length, "plugins"));
  },
};

export const PLUGIN_COMMANDS: readonly Command[] = [ls];
