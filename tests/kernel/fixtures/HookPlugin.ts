import { definePlugin, registerHook } from "@agent-harness/kernel";

// A plugin that declares both hook capabilities and registers an observer and a gate with forbidden extras (`builtin`, an open failure,
// a long timeout, a prefixed id). Each refusal is kept in `globalThis.hookRefusals` by row id.
const refusals = ((globalThis as Record<string, unknown>)["hookRefusals"] ??= {}) as Record<string, string[]>;

export default definePlugin({
  name: "hook-plugin",
  inject: ["hooks"],
  capabilities: ["hooks_observe", "hooks_gate"],
  apply(ctx) {
    const row = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "";
    const base = { event: "pre_tool_use", handler: () => undefined, builtin: true, failure: "open", timeoutMs: 99_999 };
    for (const spec of [
      { ...base, id: "builtin:watch", kind: "observe" },
      { ...base, id: "plugin:guard", kind: "gate" },
    ]) {
      try {
        registerHook(ctx, spec as never);
      } catch (error) {
        (refusals[row] ??= []).push((error as { code?: string }).code ?? String(error));
      }
    }
  },
});
