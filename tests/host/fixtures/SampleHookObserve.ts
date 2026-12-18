import { definePlugin, registerHook } from "@agent-harness/kernel";

// A probe-style observer (`hooks_observe` only) whose handler throws: after 5 failures its breaker skips it. Each run is counted in `globalThis.sampleObserved`.
const g = globalThis as Record<string, unknown>;

export default definePlugin({
  name: "sample-observe",
  inject: ["hooks"],
  capabilities: ["hooks_observe"],
  apply(ctx) {
    registerHook(ctx, {
      id: "watch",
      event: "post_tool_use",
      kind: "observe",
      matcher: "sample_*",
      handler: () => {
        g["sampleObserved"] = ((g["sampleObserved"] as number | undefined) ?? 0) + 1;
        throw new Error("observer failed");
      },
    });
  },
});
