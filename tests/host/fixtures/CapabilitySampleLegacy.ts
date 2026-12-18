import { definePlugin, registerTurnTools } from "@agent-harness/kernel";

// A bundled plugin with the `capabilities` field ABSENT (the legacy rule): it gets the six contribute_* names and nothing else. Its apply tries
// `registerTurnTools` (refused) and registers one entry in each of the six contribute_* registries. What each try did is kept in
// `globalThis.capSampleLegacy` as { turnTools: <error code or "allowed">, contribute: { <registry>: <"ok" or error code> } }.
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
