import { definePlugin, registerTurnTools } from "@agent-harness/kernel";

// A plugin that registers turn tools under three local ids (plain, `plugin:other:x`, `builtin:y`). Each refusal is kept in
// `globalThis.turnToolsRefusals` by row id.
const refusals = ((globalThis as Record<string, unknown>)["turnToolsRefusals"] ??= {}) as Record<string, string[]>;

export default definePlugin({
  name: "turn-tools-plugin",
  inject: ["turnTools"],
  capabilities: ["turn_tools"],
  apply(ctx) {
    const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "";
    for (const id of ["plain", "plugin:other:x", "builtin:y"]) {
      try {
        registerTurnTools(ctx, { id, factory: () => undefined });
      } catch (error) {
        (refusals[row] ??= []).push((error as { code?: string }).code ?? String(error));
      }
    }
  },
});
