import { definePlugin } from "@agent-harness/kernel";

// A plugin that declares `contribute_tools` and registers one tool: what a path row does when its grant is missing or given.
export default definePlugin({
  name: "cap-tool",
  inject: ["tools"],
  capabilities: ["contribute_tools"],
  apply(ctx) {
    ctx.tools.register("cap-tool", { name: "cap-tool" } as never, ctx);
  },
});
