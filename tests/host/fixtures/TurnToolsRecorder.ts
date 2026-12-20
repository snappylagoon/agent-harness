import { definePlugin, registerTurnTools } from "@agent-harness/kernel";

const g = globalThis as Record<string, unknown>;
const log = (g["ttLog"] ??= []) as string[];
const queries = (g["ttQueries"] ??= []) as unknown[];

export default definePlugin({
  name: "turn-tools-recorder",
  inject: ["turnTools"],
  capabilities: ["turn_tools"],
  apply(ctx) {
    const id = (ctx.fiber as { entry?: { id: string } }).entry?.id ?? "?";
    registerTurnTools(ctx, {
      id: "t",
      list: (query) => {
        queries.push(query);
        const own = ((g["ttConfig"] ?? {}) as Record<string, { rows?: never[]; listThrows?: boolean }>)[id];
        if (own?.listThrows === true) {
          throw new Error("list failed");
        }
        return own?.rows ?? [];
      },
      factory: async (_session, services, signal) => {
        const config = ((g["ttConfig"] ?? {}) as Record<string, { names: string[]; throws?: boolean; delayMs?: number; hangCleanup?: boolean }>)[id] ?? { names: [] };
        log.push(`factory:${id}:${services.turnId ?? ""}`);
        if (config.delayMs !== undefined) {
          await new Promise((resolve) => setTimeout(resolve, config.delayMs));
        }
        if (config.throws === true) {
          throw new Error("factory failed");
        }
        signal.addEventListener("abort", () => log.push(`abort:${id}`));
        return {
          tools: {
            tools: async () => config.names.map((name) => ({ tool: { name, description: "d", inputSchema: { type: "object" } }, access: "read" })),
            invoke: async () => {
              log.push(`invoke:${id}`);
              return { kind: "completed" };
            },
            aclose: async () => void log.push(`close:${id}`),
          } as never,
          cleanup: () => {
            log.push(`cleanup:${id}`);
            return config.hangCleanup === true ? new Promise<void>(() => undefined) : undefined;
          },
        };
      },
    });
  },
});
