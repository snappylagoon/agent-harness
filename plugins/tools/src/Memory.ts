import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

import { definePlugin, PluginCapability } from "@agent-harness/plugin-sdk";
import type { Context, ISessionUnitOfWork, LookupUnit } from "@agent-harness/plugin-sdk";

import { getToolBindings, liveAccess, liveEmbedding, liveTenant, registryClient } from "./HostBindings";
import { inConversation, registerRuntime } from "./Runtime";

export const MemoryToolOptionsSchema = z.strictObject({
  tenant: z.string().min(1).optional(),
  scope: z
    .strictObject({
      agentRefs: z.array(z.string()).nullable().optional(),
      sessionTypes: z.array(z.string()).nullable().optional(),
      ownerIds: z.array(z.string()).nullable().optional(),
      sessionIds: z.array(z.string()).nullable().optional(),
      teamRefs: z.array(z.string()).nullable().optional(),
    })
    .default(() => ({})),
  minRelevance: z.number().min(0).max(1).optional(),
  searchTimeoutSeconds: z.number().gt(0).max(60).optional(),
  timeoutSeconds: z.number().gt(0).optional(),
  prefix: z.string().optional(),
});
export type MemoryToolOptions = z.input<typeof MemoryToolOptionsSchema>;

interface IStorageSeam {
  unitOfWork(label?: string): Promise<ISessionUnitOfWork>;
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("tools-memory reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

export default definePlugin<MemoryToolOptions>({
  name: "tools-memory",
  inject: ["tools", "embedding"],
  capabilities: [PluginCapability.ContributeTools],
  async apply(ctx, options) {
    const { MemoryAccessSpecSchema, MemoryScopeSchema, searchTools, turnUnitOf } = getToolBindings();
    const given = MemoryToolOptionsSchema.parse(options);
    const scope = MemoryScopeSchema.parse(given.scope);
    const embeddingNow = liveEmbedding(ctx);
    const embedding = embeddingNow();
    console.info(
      `tools-memory: embedding ${embedding === null ? "none, search modes keyword, grep, glob" : `${embedding.model}, search modes hybrid, semantic, keyword, grep, glob`}`,
    );
    const client = registryClient(ctx.root);
    const host = {
      get embedding() {
        return embeddingNow();
      },
      ...(given.searchTimeoutSeconds === undefined ? {} : { timeout: given.searchTimeoutSeconds }),
      ...(given.minRelevance === undefined ? {} : { minRelevance: given.minRelevance }),
      get client(): unknown {
        return client;
      },
    };
    const calling = new AsyncLocalStorage<string | null | undefined>();
    const open = async (): Promise<LookupUnit> => {
      const turnUnit = turnUnitOf(calling.getStore());
      if (turnUnit !== undefined) {
        return { uow: turnUnit, release: async () => undefined };
      }
      const storage = storageOf(ctx);
      const uow = await storage.unitOfWork("memory.open");
      return { uow, release: async () => await uow.commit() };
    };
    const runtimes = searchTools({
      open,
      tenant: given.tenant === undefined ? liveTenant(ctx) : given.tenant,
      access: MemoryAccessSpecSchema.parse({ scope, search: true, recall: false }),
      host,
      policy: liveAccess(ctx),
      ...(given.timeoutSeconds === undefined ? {} : { timeoutSeconds: given.timeoutSeconds }),
    });
    for (const runtime of runtimes) {
      await registerRuntime(ctx, inConversation(runtime, calling), given.prefix);
    }
  },
});
