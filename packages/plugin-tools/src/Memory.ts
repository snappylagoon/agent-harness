import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

import { definePlugin } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";

import { registryClient } from "@agent-harness/plugin-providers/Resolve";
import { liveAccess } from "@agent-harness/plugin-seams/Access";
import { liveEmbedding } from "@agent-harness/plugin-seams/Embedding";
import { liveTenant } from "@agent-harness/plugin-seams/Tenant";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import { MemoryAccessSpecSchema, MemoryScopeSchema } from "@agent-harness/sessions/MemoryQuery";
import type { LookupUnit } from "@agent-harness/sessions/MemoryLookup";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { searchTools } from "@agent-harness/sessions/SearchTools";
import { turnUnitOf } from "@agent-harness/sessions/TurnUnits";
import type { IAiToolRuntime } from "@agent-harness/agent";

/**
 * What a plugins file says to mount the four search tools (`memory_search`, `memory_read`, `session_search`, `session_read`):
 * the facts of one tenant, as far as `scope` lets the agent see them, and the turns of that tenant's sessions the caller may
 * view. The person a call is for is the caller of the tool call (the session's owner); a call only narrows what `scope` and the
 * deployment's access policy reach, never widens it, and the store filters by tenant, owner and visibility itself.
 *
 *     - id: memory
 *       module: ./packages/plugin-tools/src/Memory.ts
 *       options:
 *         tenant: acme                                           # left out: the `tenant` seam's (default `default`)
 *         scope: { agentRefs: [support-bot] }                    # the most the agent may see of facts; none: every agent's
 *
 * The embedding model is not an option here: it is the `embedding` seam's (`plugin-seams/Embedding`), the one home of it, and
 * the plugin waits until that seam is mounted. The mode is logged once at startup: `none` offers the search modes `keyword`,
 * `grep` and `glob`; a model adds `hybrid` and `semantic` (the default mode is `hybrid` with a model, `keyword` without). The
 * access policy is the `access` seam's (owner-only while none is mounted). A change of the embedding seam re-applies the plugin.
 */
export const MemoryToolOptionsSchema = z.strictObject({
  /** The tenant whose facts and sessions the tools read; left out: the `tenant` seam's. */
  tenant: z.string().min(1).optional(),
  /** The most the agent may see of the tenant's facts: each field narrows, a field left out leaves it open. */
  scope: z
    .strictObject({
      agentRefs: z.array(z.string()).nullable().optional(),
      sessionTypes: z.array(z.string()).nullable().optional(),
      ownerIds: z.array(z.string()).nullable().optional(),
      sessionIds: z.array(z.string()).nullable().optional(),
      teamRefs: z.array(z.string()).nullable().optional(),
    })
    .default(() => ({})),
  /** The least relevance (0 to 1) a fact needs to come back from `memory_search` when the call names none; left out: 0.4 for words, and with an embedding the floor measured for that model (0.12 to 0.42, `search/RelevanceFloors.ts`). */
  minRelevance: z.number().min(0).max(1).optional(),
  /** How long one search may take, in seconds (2 by default). */
  searchTimeoutSeconds: z.number().gt(0).max(60).optional(),
  /** How long a tool waits for its answer, in seconds (10 by default). */
  timeoutSeconds: z.number().gt(0).optional(),
  /** Put before each tool's registry id (`memory_search` ...). */
  prefix: z.string().optional(),
});
export type MemoryToolOptions = z.input<typeof MemoryToolOptionsSchema>;

/** The storage seam as this plugin uses it: a unit of work, and whether each unit has a connection of its own. */
interface IStorageSeam {
  unitOfWork(): Promise<ISessionUnitOfWork>;
  readonly capabilities?: { readonly concurrentUnits?: boolean };
}

function storageOf(ctx: Context): IStorageSeam {
  const seam = (ctx.root as unknown as { storage?: Partial<IStorageSeam> }).storage;
  if (seam === undefined || typeof seam.unitOfWork !== "function") {
    throw new Error("tools-memory reads the `storage` seam, and no storage plugin is mounted");
  }
  return seam as IStorageSeam;
}

/**
 * Plugin `tools-memory`: the four search tools, registered once. It reads the storage seam as it is at each call (a swapped
 * store is followed), the model client from the registries as they are at each call, and logs the embedding mode it was given.
 */
export default definePlugin<MemoryToolOptions>({
  name: "tools-memory",
  inject: ["tools", "embedding"],
  async apply(ctx, options) {
    const given = MemoryToolOptionsSchema.parse(options);
    const scope = MemoryScopeSchema.parse(given.scope);
    const embeddingNow = liveEmbedding(ctx);
    const embedding = embeddingNow();
    console.info(
      `tools-memory: embedding ${embedding === null ? "none, search modes keyword, grep, glob" : `${embedding.model}, search modes hybrid, semantic, keyword, grep, glob`}`,
    );
    // one client for the plugin's life: it reads the registries at each call, and rebuilds a binding whose provider was replaced
    const client = registryClient(ctx.root);
    const host = {
      // the seam as it is at each call: the modes the tools offer are those of this apply, and a change of the seam re-applies it
      get embedding() {
        return embeddingNow();
      },
      ...(given.searchTimeoutSeconds === undefined ? {} : { timeout: given.searchTimeoutSeconds }),
      ...(given.minRelevance === undefined ? {} : { minRelevance: given.minRelevance }),
      get client(): unknown {
        return client;
      },
    };
    // the conversation of the call being run: inside a turn, the tools read through the turn's own unit (a second one would wait for its lease)
    const calling = new AsyncLocalStorage<string | null | undefined>();
    const open = async (): Promise<LookupUnit> => {
      const turnUnit = turnUnitOf(calling.getStore());
      if (turnUnit !== undefined) {
        return { uow: turnUnit, release: async () => undefined };
      }
      const storage = storageOf(ctx);
      const uow = await storage.unitOfWork();
      // a store that leases a connection per unit needs it back; one that shares a unit (a file) must not end the turn's own
      return { uow, release: async () => (storage.capabilities?.concurrentUnits === true ? await uow.commit() : undefined) };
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

/** `runtime`, with each call run in the scope of its conversation id (what `open` reads to find the turn's unit). */
function inConversation(runtime: IAiToolRuntime, scope: AsyncLocalStorage<string | null | undefined>): IAiToolRuntime {
  return {
    ...(runtime.name === undefined ? {} : { name: runtime.name }),
    ...(runtime.offersOwn === undefined ? {} : { offersOwn: runtime.offersOwn }),
    tools: (enabled) => runtime.tools(enabled),
    invoke: (call) => scope.run(call.conversationId, () => runtime.invoke(call)),
    ...(runtime.unasked === undefined ? {} : { unasked: (call) => runtime.unasked!(call) }),
    ...(runtime.open === undefined ? {} : { open: () => runtime.open!() }),
    ...(runtime.aclose === undefined ? {} : { aclose: () => runtime.aclose!() }),
  };
}
