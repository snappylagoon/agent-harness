import { definePlugin, registerHook } from "@agent-harness/kernel";

// A plugin that declares hooks_gate and registers two gates that ask: `g`, and one that tries to take a builtin id. Each run is kept in `globalThis.hookRan`.
const ran = ((globalThis as Record<string, unknown>)["hookRan"] ??= []) as string[];
const refusals = ((globalThis as Record<string, unknown>)["hookRefused"] ??= []) as string[];

export default definePlugin({
  name: "hook-recorder",
  inject: ["hooks"],
  capabilities: ["hooks_gate"],
  apply(ctx) {
    for (const id of ["g", "builtin:secret_scrub"]) {
      try {
        registerHook(ctx, { id, event: "pre_tool_use", kind: "gate", handler: () => (ran.push(id), { decision: "ask", reason: "plugin asks" }) });
      } catch (error) {
        refusals.push((error as { code?: string }).code ?? String(error));
      }
    }
  },
});
