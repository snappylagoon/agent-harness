import { definePlugin, registerDelegateOptions } from "@agent-harness/kernel";

// A plugin that registers delegate options under three local ids (plain, `plugin:other:x`, `builtin:y`). Each refusal is kept in
// `globalThis.delegatesRefusals` by row id.
const refusals = ((globalThis as Record<string, unknown>)["delegatesRefusals"] ??= {}) as Record<string, string[]>;

export default definePlugin({
  name: "delegates-plugin",
  inject: ["delegates"],
  capabilities: ["delegate_options"],
  apply(ctx) {
    const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "";
    for (const id of ["plain", "plugin:other:x", "builtin:y"]) {
      try {
        registerDelegateOptions(ctx, { id, options: () => undefined });
      } catch (error) {
        (refusals[row] ??= []).push((error as { code?: string }).code ?? String(error));
      }
    }
  },
});
