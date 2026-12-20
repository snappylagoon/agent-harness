import { definePlugin } from "@agent-harness/kernel";

export default definePlugin({
  name: "cap-tool",
  inject: ["tools"],
  capabilities: ["contribute_tools"],
  apply(ctx) {
    ctx.tools.register("cap-tool", { name: "cap-tool" } as never, ctx);
  },
});
