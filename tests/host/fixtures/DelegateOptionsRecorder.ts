import { definePlugin, registerDelegateOptions } from "@agent-harness/kernel";

const g = globalThis as Record<string, unknown>;

export default definePlugin({
  name: "delegate-options-recorder",
  inject: ["delegates"],
  capabilities: ["delegate_options"],
  apply(ctx) {
    const id = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "?";
    const own = (): { options?: unknown; throws?: boolean; delayMs?: number; agents?: string[] } => ((g["doConfig"] ?? {}) as Record<string, never>)[id] ?? {};
    registerDelegateOptions(ctx, {
      id: "d",
      ...(own().agents === undefined ? {} : { agents: own().agents }),
      options: async () => {
        const config = own();
        if (config.delayMs !== undefined) {
          await new Promise((resolve) => setTimeout(resolve, config.delayMs));
        }
        if (config.throws === true) {
          throw new Error("options failed");
        }
        return config.options as never;
      },
    });
  },
});
