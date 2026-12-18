import { definePlugin, registerHook } from "@agent-harness/kernel";

// A plugin whose gate always throws: it fails closed, and its breaker opens after 5 failures in a row.
export default definePlugin({
  name: "sample-throw",
  inject: ["hooks"],
  capabilities: ["hooks_gate"],
  apply(ctx) {
    registerHook(ctx, {
      id: "boom",
      event: "post_tool_use",
      kind: "gate",
      matcher: "sample_*",
      handler: () => {
        throw new Error("gate failed");
      },
    });
  },
});
