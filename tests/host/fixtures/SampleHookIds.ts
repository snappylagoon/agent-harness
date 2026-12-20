import { definePlugin, registerHook } from "@agent-harness/kernel";

export default definePlugin({
  name: "sample-ids",
  inject: ["hooks"],
  capabilities: ["hooks_gate"],
  apply(ctx) {
    registerHook(ctx, { id: "secret_scrub", event: "post_tool_use", kind: "gate", matcher: "sample_*", handler: () => undefined });
  },
});
