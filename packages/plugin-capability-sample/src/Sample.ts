import { AiToolSpecSchema, HookDecisionKind, aiToolCompleted } from "@agent-harness/agent";
import type { AiToolInvocation, AiToolList } from "@agent-harness/agent";
import { definePlugin, registerHook, registerTurnTools } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";
import type { PluginCollection } from "@agent-harness/plugin-data";

import { sampleNotesManifest } from "./Manifest";
import { SAMPLE_CAPABILITIES, SampleIds, SamplePlugin } from "./Names";
import { sampleScrub } from "./Scrub";
import { runSampleTool, sampleToolRows, sampleToolSpec } from "./Tool";
import type { SampleNoteRecord } from "./Tool";

// The capability sample plugin (docs/PLUGIN_CAPABILITIES.md). This file grows one seam at a time: the hook, the data collection and the per-turn
// tool `sample_note` (seam 2) now, the plugin events in the next step. `capabilities` is exact: it lists all of them from the start; the data grant
// comes from the `data` declaration below, which the kernel folds in as `data:<collection>`.

/** The part of a collection handle the counter needs. */
export type SampleCounterStore = Pick<PluginCollection, "get" | "upsert">;

/**
 * Seam 4: the counter of scrubbed tokens, one record `scrub-stats` in scope `user`. The scope id is the payload tenant: it is stable across
 * sessions. The record is `{ text, scrubbed, hits }` because the collection schema requires the first two; only the number is stored, never a token.
 * Increments run one after the other (a promise chain) so two hits do not lose a count. The write is best effort and never awaited by the hook:
 * a slow or failing store cannot change the verdict or hit the 2 s gate limit.
 */
function counterOf(notes: SampleCounterStore): { add: (tenant: string, hits: number) => void; idle: () => Promise<void> } {
  let chain: Promise<void> = Promise.resolve();
  return {
    add(tenant, hits) {
      const scope = { kind: "user", id: tenant };
      chain = chain
        .then(async () => {
          const before = (await notes.get(SampleIds.Counter, [scope]))?.data["hits"];
          const total = (typeof before === "number" ? before : 0) + hits;
          await notes.upsert(SampleIds.Counter, { text: SampleIds.Counter, scrubbed: true, hits: total }, { scope });
        })
        .catch(() => undefined);
    },
    idle: () => chain,
  };
}

/** Seam 1: the gate handler. It never throws and never prints the token; each scrub adds its hits to the counter (seam 4). */
export function scrubHandler(notes: SampleCounterStore): { handler: (payload: unknown) => unknown; idle: () => Promise<void> } {
  const counter = counterOf(notes);
  const handler = (payload: unknown): unknown => {
    try {
      const response = (payload as { tool_response?: unknown }).tool_response;
      if (typeof response !== "string") {
        return undefined;
      }
      const scrubbed = sampleScrub(response);
      if (scrubbed === null) {
        return undefined;
      }
      const tenant = (payload as { tenant?: unknown }).tenant;
      if (typeof tenant === "string") {
        counter.add(tenant, scrubbed.hits);
      }
      return { decision: HookDecisionKind.Allow, reason: `scrubbed ${scrubbed.hits} acme_tok_ token(s)`, modified_output: scrubbed.text };
    } catch {
      return undefined;
    }
  };
  return { handler, idle: counter.idle };
}

/** Seam 1: a `post_tool_use` gate that scrubs the `acme_tok_` secret shape that core does not know. */
function registerScrubHook(ctx: Parameters<typeof registerHook>[0], notes: SampleCounterStore): void {
  registerHook(ctx, {
    id: SampleIds.Hook,
    event: "post_tool_use",
    kind: "gate",
    matcher: SampleIds.HookMatcher,
    handler: scrubHandler(notes).handler as never,
  });
}

/** The part of a collection handle the tool needs. */
export type SampleToolStore = Pick<PluginCollection, "create">;

/**
 * Seam 2: the per-turn tool. `list` is pure (the row `tools.list` shows before any turn). The factory gives one runtime for the turn: it offers
 * `sample_note` when `enabled` lists it, and each call stores one record in scope `session` (the turn's session). It never throws: a bad input
 * or a store failure is an error result, not an exception. A call after a revoke never reaches this runtime: the host refuses it first.
 */
function registerNoteTool(ctx: Parameters<typeof registerTurnTools>[0], notes: SampleToolStore): void {
  registerTurnTools(ctx, {
    id: SampleIds.TurnTools,
    list: () => [...sampleToolRows()],
    factory: (_session, services) => {
      const store = {
        async put(record: SampleNoteRecord) {
          const created = await notes.create({ ...record }, { scope: { kind: "session", id: services.sessionId } });
          return { id: created.id };
        },
      };
      const runtime = {
        async tools(enabled: AiToolList) {
          if (!enabled.every && !enabled.names.has(sampleToolSpec.name)) {
            return [];
          }
          const { name, description, input, access } = sampleToolSpec;
          return [AiToolSpecSchema.parse({ tool: { name, description, inputSchema: input }, access })];
        },
        async invoke(call: AiToolInvocation) {
          const result = await runSampleTool(call.input, store);
          return aiToolCompleted(JSON.stringify(result));
        },
      };
      return { tools: runtime as never };
    },
  });
}

export default definePlugin({
  name: SamplePlugin.Name,
  inject: ["hooks", "data", "turnTools"],
  capabilities: [...SAMPLE_CAPABILITIES],
  data: { collections: [SampleIds.Collection] },
  async apply(ctx) {
    const data = dataOf(ctx as Context);
    const notes = await data.collection(SamplePlugin.Name, sampleNotesManifest() as never);
    registerScrubHook(ctx, notes);
    registerNoteTool(ctx, notes);
    // An unmount keeps the data and sets the ledger state to `disabled` (docs/PLUGIN_DATA.md); the service does not do it by itself. Best effort.
    ctx.effect(() => () => void data.disable(SamplePlugin.Name, SampleIds.Collection).catch(() => undefined));
  },
});
