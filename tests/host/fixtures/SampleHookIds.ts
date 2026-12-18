import { definePlugin, registerHook } from "@agent-harness/kernel";

// A plugin that registers the local id of the core scrub: its hook is still `plugin:<row>:secret_scrub`.
export default definePlugin({
  name: "sample-ids",
  inject: ["hooks"],
  capabilities: ["hooks_gate"],
  apply(ctx) {
    registerHook(ctx, { id: "secret_scrub", event: "post_tool_use", kind: "gate", matcher: "sample_*", handler: () => undefined });
  },
});
