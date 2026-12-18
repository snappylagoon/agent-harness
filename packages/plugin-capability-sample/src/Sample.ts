import { AiToolSpecSchema, HookDecisionKind, aiToolCompleted } from "@agent-harness/agent";
import type { AiToolInvocation, AiToolList } from "@agent-harness/agent";
import { definePlugin, registerHook, registerTurnTools } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";
import type { PluginCollection } from "@agent-harness/plugin-data";

import { sampleNotesManifest } from "./Manifest";
import { SAMPLE_CAPABILITIES, SampleEvent, SampleIds, SamplePlugin } from "./Names";
import { sampleScrub } from "./Scrub";
import { runSampleTool, sampleToolRows, sampleToolSpec } from "./Tool";
import type { SampleNoteRecord } from "./Tool";

// The capability sample plugin (docs/PLUGIN_CAPABILITIES.md). This file grows one seam at a time: the hook, the data collection and the per-turn
// tool `sample_note` (seam 2) and the plugin events (seam 3: `note_added`, `changed`, an own subscription). `capabilities` is exact: it lists all of them from the start; the data grant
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

/** The reason the plugin gives for its `changed` event. */
const MOUNTED_REASON = "mounted";

/** What the plugin does with the event service: publish its own types, read its own pattern. Both calls may throw; the callers swallow. */
export interface SampleEvents {
  publish(type: string, data: Record<string, unknown>): Promise<void>;
  subscribe(topics: readonly string[], onEvent: () => void): () => void;
}

/**
 * Seam 3: reads `ctx.pluginEvents` at each use (the host provides it, it is not an inject key, so it may be absent while `apply` runs). A booted
 * plugin's ctx holds the host service itself, whose calls name the plugin first; the capability-checked view (`guardCtx`) has no such argument.
 * Both shapes are served. Absent: undefined, and the caller does nothing.
 */
function eventsOf(ctx: object): SampleEvents | undefined {
  const service = (ctx as { pluginEvents?: unknown }).pluginEvents;
  if (typeof service !== "object" || service === null) {
    return undefined;
  }
  const raw = "core" in service;
  const publish = (service as { publish: (...args: unknown[]) => Promise<void> }).publish;
  const subscribe = (service as { subscribe: (...args: unknown[]) => () => void }).subscribe;
  return {
    publish: async (type, data) => (raw ? await publish.call(service, SamplePlugin.Name, type, data) : await publish.call(service, type, data)),
    subscribe: (topics, onEvent) => (raw ? subscribe.call(service, SamplePlugin.Name, topics, onEvent) : subscribe.call(service, topics, onEvent)),
  };
}

/** The `changed` event: sent once, at mount, or at the first tool call when the service was not there yet. Never throws. */
function changedPublisher(ctx: object): () => Promise<void> {
  let sent = false;
  return async () => {
    if (sent) {
      return;
    }
    try {
      const events = eventsOf(ctx);
      if (events === undefined) {
        return;
      }
      sent = true;
      await events.publish(SampleEvent.Changed, { reason: MOUNTED_REASON });
    } catch {
      // best effort
    }
  };
}

/** The part of a collection handle the tool needs. */
export type SampleToolStore = Pick<PluginCollection, "create">;

/**
 * Seam 2: the per-turn tool. `list` is pure (the row `tools.list` shows before any turn). The factory gives one runtime for the turn: it offers
 * `sample_note` when `enabled` lists it, and each call stores one record in scope `session` (the turn's session). It never throws: a bad input
 * or a store failure is an error result, not an exception. A call after a revoke never reaches this runtime: the host refuses it first.
 */
function registerNoteTool(ctx: Parameters<typeof registerTurnTools>[0], notes: SampleToolStore, announce: () => Promise<void>): void {
  registerTurnTools(ctx, {
    id: SampleIds.TurnTools,
    list: () => [...sampleToolRows()],
    factory: (_session, services) => {
      const store = {
        async put(record: SampleNoteRecord) {
          const created = await notes.create({ ...record }, { scope: { kind: "session", id: services.sessionId } });
          // write first, then publish: a failed create publishes nothing, a failed publish does not fail the tool. Ids only, never the text.
          try {
            await eventsOf(ctx)?.publish(SampleEvent.NoteAdded, { note_id: created.id, session_id: services.sessionId });
          } catch {
            // best effort
          }
          void announce();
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
    const announce = changedPublisher(ctx);
    registerNoteTool(ctx, notes, announce);
    // Seam 3: the plugin reads its own events, to prove the read path. A counter only; the handler never throws.
    let seen = 0;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = eventsOf(ctx)?.subscribe([SampleEvent.Pattern], () => {
        seen += 1;
      });
    } catch {
      // best effort
    }
    void seen;
    await announce();
    // An unmount keeps the data and sets the ledger state to `disabled` (docs/PLUGIN_DATA.md); the service does not do it by itself. Best effort.
    ctx.effect(() => () => {
      try {
        unsubscribe?.();
      } catch {
        // already ended
      }
      void data.disable(SamplePlugin.Name, SampleIds.Collection).catch(() => undefined);
    });
  },
});
