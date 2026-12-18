import { PluginCapability } from "./Capabilities";
import { CapabilityDeniedError, requireCapability } from "./CapabilityCtx";
import type { IGuardOptions } from "./CapabilityCtx";
import type { IEventsService, IPluginEventView } from "./Entries";

// The per-plugin, capability-gated view of `ctx.events` (docs/PLUGIN_CAPABILITIES.md, Events). The naming rules of a published type
// live in `checkPluginEventType` (packages/event-bus); the kernel does not import the event bus, so the few rules it needs are copied
// here and tests/kernel/PluginEvents.test.ts pins them to the same table.

export interface IPluginEventsOptions extends IGuardOptions {
  /** The `events_subscribe:<topic>` arguments granted to the plugin, read at each use. */
  readonly grantedTopics: () => readonly string[];
}

export interface IPluginEventsFacade {
  publish(type: string, data: Record<string, unknown>, within?: object): Promise<void>;
  subscribe(topics: readonly string[], onEvent: (event: IPluginEventView) => void, options?: { after?: number; signal?: AbortSignal }): () => void;
}

const RESERVED_IDS: readonly string[] = ["enabled", "disabled"];
const WAKE_OPS: readonly string[] = ["create", "update", "delete"];

/** The reason a plugin may not publish `type`, or null. */
function publishProblem(pluginId: string, type: string): string | null {
  if (pluginId === "" || pluginId.includes(".") || pluginId.includes("*") || RESERVED_IDS.includes(pluginId)) {
    return `plugin id "${pluginId}" cannot publish events`;
  }
  if (type.includes("*")) {
    return "a published type has no wildcard";
  }
  const prefix = `plugin.${pluginId}.`;
  if (!type.startsWith(prefix)) {
    return `the type must start with "${prefix}"`;
  }
  const rest = type.slice(prefix.length).split(".");
  if (rest.some((segment) => segment === "")) {
    return "the type needs at least one segment after the prefix and no empty segment";
  }
  if (rest.length === 2 && WAKE_OPS.includes(rest[1] as string)) {
    return "a four-segment type ending in create, update or delete is a plugin data wake";
  }
  return null;
}

function topicProblem(topic: string): string | null {
  const parts = topic.split(".");
  if (topic === "" || parts.some((part) => part === "")) {
    return "a topic has no empty segment";
  }
  const last = parts.length - 1;
  if (parts.some((part, i) => (part.includes("*") && part !== "*" && part !== "**") || (part === "**" && i !== last))) {
    return "`*` is a whole segment and `**` only the last";
  }
  return null;
}

/** Whether every type `requested` can match is matched by `granted`: equal or narrower, never wider. */
export function topicCovers(granted: string, requested: string): boolean {
  const g = granted.split(".");
  const r = requested.split(".");
  for (let i = 0; i < g.length; i += 1) {
    if (g[i] === "**") {
      return i === g.length - 1 && r.length > i;
    }
    if (i >= r.length) {
      return false;
    }
    if (g[i] === "*" ? r[i] === "**" : r[i] !== g[i]) {
      return false;
    }
  }
  return g.length === r.length;
}

export function pluginEventsView(service: IEventsService, options: IPluginEventsOptions): IPluginEventsFacade {
  const plugin = options.pluginId;
  return {
    async publish(type, data, within) {
      requireCapability(options, PluginCapability.EventsPublish);
      const problem = publishProblem(plugin, type);
      if (problem !== null) {
        throw new Error(`plugin "${plugin}" cannot publish "${type}": ${problem}`);
      }
      await service.publish(plugin, type, data, within);
    },
    subscribe(topics, onEvent, subscribeOptions) {
      requireCapability(options, PluginCapability.EventsSubscribe);
      const granted = options.grantedTopics();
      for (const topic of topics) {
        const problem = topicProblem(topic);
        if (problem !== null) {
          throw new Error(`plugin "${plugin}" cannot subscribe to "${topic}": ${problem}`);
        }
        if (!granted.some((grant) => topicCovers(grant, topic))) {
          options.onDenied?.(plugin, PluginCapability.EventsSubscribe);
          throw new CapabilityDeniedError(plugin, PluginCapability.EventsSubscribe);
        }
      }
      return service.subscribe(plugin, topics, onEvent, subscribeOptions);
    },
  };
}
