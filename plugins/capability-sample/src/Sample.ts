import { AiToolSpecSchema, HookDecisionKind, aiToolCompleted } from "@agent-harness/plugin-sdk";
import type { AiToolInvocation, AiToolList } from "@agent-harness/plugin-sdk";
import { definePlugin, registerHook, registerTurnTools } from "@agent-harness/plugin-sdk";
import type { Context } from "@agent-harness/plugin-sdk";
import { dataOf } from "@agent-harness/plugin-sdk";
import type { PluginCollection } from "@agent-harness/plugin-sdk";

import { sampleNotesManifest } from "./Manifest";
import { SAMPLE_CAPABILITIES, SampleEvent, SampleIds, SamplePlugin } from "./Names";
import { sampleScrub } from "./Scrub";
import { runSampleTool, sampleToolRows, sampleToolSpec } from "./Tool";
import type { SampleNoteRecord } from "./Tool";


export type SampleCounterStore = Pick<PluginCollection, "get" | "upsert">;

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

function registerScrubHook(ctx: Parameters<typeof registerHook>[0], notes: SampleCounterStore): void {
  registerHook(ctx, {
    id: SampleIds.Hook,
    event: "post_tool_use",
    kind: "gate",
    matcher: SampleIds.HookMatcher,
    handler: scrubHandler(notes).handler as never,
  });
}

const MOUNTED_REASON = "mounted";

export interface SampleEvents {
  publish(type: string, data: Record<string, unknown>): Promise<void>;
  subscribe(topics: readonly string[], onEvent: () => void): () => void;
}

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
    }
  };
}

export type SampleToolStore = Pick<PluginCollection, "create">;

function registerNoteTool(ctx: Parameters<typeof registerTurnTools>[0], notes: SampleToolStore, announce: () => Promise<void>): void {
  registerTurnTools(ctx, {
    id: SampleIds.TurnTools,
    list: () => [...sampleToolRows()],
    factory: (_session, services) => {
      const store = {
        async put(record: SampleNoteRecord) {
          const created = await notes.create({ ...record }, { scope: { kind: "session", id: services.sessionId } });
          try {
            await eventsOf(ctx)?.publish(SampleEvent.NoteAdded, { note_id: created.id, session_id: services.sessionId });
          } catch {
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
    let seen = 0;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = eventsOf(ctx)?.subscribe([SampleEvent.Pattern], () => {
        seen += 1;
      });
    } catch {
    }
    void seen;
    await announce();
    ctx.effect(() => () => {
      try {
        unsubscribe?.();
      } catch {
      }
      return data.disable(SamplePlugin.Name, SampleIds.Collection).catch(() => undefined);
    });
  },
});
