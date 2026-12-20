import { definePlugin, registerTurnTools } from "@agent-harness/kernel";

const g = globalThis as Record<string, unknown>;

const outcome = (work: () => unknown): string => {
  try {
    work();
    return "ok";
  } catch (error) {
    return String((error as { code?: unknown }).code ?? (error as Error).name);
  }
};

export default definePlugin({
  name: "capability-sample-legacy",
  inject: ["tools", "skills", "agents", "commands", "ui", "prompts", "turnTools"],
  apply(ctx) {
    const entry = { id: "legacy" } as never;
    const turnTools = outcome(() => registerTurnTools(ctx, { id: "t", list: () => [], factory: async () => ({ tools: {} as never }) }));
    g["capSampleLegacy"] = {
      turnTools,
      contribute: {
        tools: outcome(() => ctx.tools.register("legacy-tool", entry, ctx)),
        skills: outcome(() => ctx.skills.register("legacy-skill", entry, ctx)),
        agents: outcome(() => ctx.agents.register("legacy-agent", entry, ctx)),
        commands: outcome(() => ctx.commands.register("legacy-command", entry, ctx)),
        ui: outcome(() => ctx.ui.register("legacy-ui", { manifest: { slot: "app.nav.item", order: 1, kind: "link", label: "Legacy", url: "https://example.com" } } as never, ctx)),
        prompts: outcome(() => ctx.prompts.register("legacy-prompt", entry, ctx)),
      },
    };
  },
});
