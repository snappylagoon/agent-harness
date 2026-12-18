/**
 * The host side of `ctx.pluginEvents` (docs/PLUGIN_CAPABILITIES.md, Events). It implements the kernel's `IEventsService` over the host's
 * transactional bus. A plugin never receives the bus: `publish` calls `Bus.publish` (so a rolled-back unit of work leaves nothing and a
 * commit publishes once) and `subscribe` hands out frozen copies of the events that `mayPluginReceive` lets through.
 *
 * Subscription states: running (loop reads the bus) -> ended (abort signal, the returned unsubscribe, host dispose, or the plugin
 * unmounted). A bus that ends by itself (storage replaced) is reopened up to `MAX_RESUBSCRIBES` times, from the last seen seq.
 * A thrown or slow handler never blocks the loop: it is not awaited, a failure is counted in `stats().handlerErrors` and dropped.
 * A gap (the cursor is older than the bus keeps) is skipped and counted in `stats().gaps`: the plugin view has no gap shape.
 */

import { Service } from "@agent-harness/kernel";
import type { Context, IEventsService, IPluginEventView } from "@agent-harness/kernel";
import { checkPluginEventType, isBusGap, pluginEventSource } from "@agent-harness/event-bus";
import type { Bus, BusEvent } from "@agent-harness/event-bus";
import { mayPluginReceive } from "./PluginEventAccess";

/** The most bytes of the JSON of a published `data` (ids and small state only). */
export const MAX_PLUGIN_EVENT_BYTES = 8192;
/** The `data` keys the host stamps or owns: a plugin may not set them. */
export const HOST_STAMPED_DATA_KEYS: readonly string[] = ["tenant", "source", "actor_id", "actor_kind"];
/** How often a subscription reopens a bus that ended by itself. */
export const MAX_RESUBSCRIBES = 5;
const RESUBSCRIBE_DELAY_MS = 100;
/** How often subscriptions of unmounted plugins are ended. */
const SWEEP_MS = 2000;

export interface IPluginEventsDeps {
  readonly bus: () => Promise<Bus>;
  readonly tenant: () => string;
  /** The `events_subscribe:<topic>` topics the plugin holds now, read for each event (a revoke takes effect at once). */
  readonly grantedTopics: (plugin: string) => readonly string[];
  /** Whether the plugin is still mounted, read for each event. */
  readonly isMounted: (plugin: string) => boolean;
}

export interface IPluginEventsStats {
  handlerErrors: number;
  gaps: number;
  dropped: number;
}

function isJson(value: unknown, depth = 0): boolean {
  if (depth > 16) {
    return false;
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every((item) => isJson(item, depth + 1));
  }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.values(value as Record<string, unknown>).every((item) => isJson(item, depth + 1));
  }
  return false;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
  }
  return value;
}

const viewOf = (event: BusEvent): IPluginEventView =>
  deepFreeze({ seq: event.seq, id: event.id, type: event.type, source: event.source, subject: event.subject, time: event.time, data: structuredClone(event.data) });

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });

export class PluginEventsCore implements IEventsService {
  private readonly live = new Map<AbortController, string>();
  private readonly counts: IPluginEventsStats = { handlerErrors: 0, gaps: 0, dropped: 0 };
  private closed = false;

  constructor(private readonly deps: IPluginEventsDeps) {}

  stats(): Readonly<IPluginEventsStats> {
    return { ...this.counts };
  }

  /** How many subscriptions of the plugin run now. */
  activeOf(plugin: string): number {
    return [...this.live.values()].filter((id) => id === plugin).length;
  }

  async publish(plugin: string, type: string, data: Record<string, unknown>, within?: object): Promise<void> {
    const check = checkPluginEventType(plugin, type);
    if (!check.ok) {
      throw new Error(`plugin "${plugin}" cannot publish "${type}": ${check.reason}`);
    }
    const forbidden = HOST_STAMPED_DATA_KEYS.find((key) => key in data);
    if (forbidden !== undefined) {
      throw new Error(`plugin "${plugin}" cannot set "${forbidden}" in event data: the host stamps it`);
    }
    if (!isJson(data)) {
      throw new Error(`plugin "${plugin}" event data must be plain JSON`);
    }
    if (Buffer.byteLength(JSON.stringify(data)) > MAX_PLUGIN_EVENT_BYTES) {
      throw new Error(`plugin "${plugin}" event data is over ${MAX_PLUGIN_EVENT_BYTES} bytes: send ids and small state only`);
    }
    const bus = await this.deps.bus();
    await bus.publish({ type, source: pluginEventSource(plugin), subject: null, data: { ...data, tenant: this.deps.tenant() } }, within);
  }

  subscribe(
    plugin: string,
    topics: readonly string[],
    onEvent: (event: IPluginEventView) => void,
    options?: { after?: number; signal?: AbortSignal },
  ): () => void {
    const control = new AbortController();
    const stop = (): void => {
      control.abort();
      this.live.delete(control);
    };
    if (this.closed || options?.signal?.aborted === true) {
      control.abort();
      return stop;
    }
    options?.signal?.addEventListener("abort", stop, { once: true });
    this.live.set(control, plugin);
    void this.run(plugin, [...topics], onEvent, options?.after, control).finally(stop);
    return stop;
  }

  /** Ends every subscription (host dispose). */
  close(): void {
    this.closed = true;
    for (const control of [...this.live.keys()]) {
      control.abort();
    }
    this.live.clear();
  }

  /** Ends the subscriptions of one plugin (it unmounted). */
  endPlugin(plugin: string): void {
    for (const [control, id] of [...this.live]) {
      if (id === plugin) {
        control.abort();
        this.live.delete(control);
      }
    }
  }

  /** Ends the subscriptions of the plugins that are no longer mounted (a quiet plugin sees no event to notice it). */
  sweep(): void {
    for (const plugin of new Set(this.live.values())) {
      if (!this.deps.isMounted(plugin)) {
        this.endPlugin(plugin);
      }
    }
  }

  private deliver(plugin: string, event: BusEvent, onEvent: (event: IPluginEventView) => void): void {
    if (!mayPluginReceive(this.deps.grantedTopics(plugin), event, this.deps.tenant(), plugin)) {
      this.counts.dropped += 1;
      return;
    }
    try {
      const result = onEvent(viewOf(event)) as unknown;
      if (result instanceof Promise) {
        result.catch(() => { this.counts.handlerErrors += 1; });
      }
    } catch {
      this.counts.handlerErrors += 1;
    }
  }

  private async run(plugin: string, topics: string[], onEvent: (event: IPluginEventView) => void, after: number | undefined, control: AbortController): Promise<void> {
    let cursor = after;
    for (let attempt = 0; attempt <= MAX_RESUBSCRIBES && !control.signal.aborted; attempt += 1) {
      try {
        const bus = await this.deps.bus();
        for await (const item of bus.subscribe(topics, { ...(cursor === undefined ? {} : { after: cursor }), signal: control.signal })) {
          if (control.signal.aborted || !this.deps.isMounted(plugin)) {
            control.abort();
            return;
          }
          if (isBusGap(item)) {
            this.counts.gaps += 1;
            continue;
          }
          cursor = item.seq;
          this.deliver(plugin, item, onEvent);
        }
      } catch {
        // the bus closed under the loop (storage replaced or host closing): try the reopen below
      }
      await wait(RESUBSCRIBE_DELAY_MS, control.signal);
    }
  }
}

/** The `events` service: a kernel `Service` over the core, ended with the context. Provide it on the root context once. */
export class PluginEventsService extends Service implements IEventsService {
  readonly core: PluginEventsCore;

  constructor(ctx: Context, deps: IPluginEventsDeps) {
    super(ctx, "pluginEvents");
    this.core = new PluginEventsCore(deps);
    ctx.effect(() => {
      const timer = setInterval(() => this.core.sweep(), SWEEP_MS);
      timer.unref?.();
      return () => {
        clearInterval(timer);
        this.core.close();
      };
    });
  }

  publish(plugin: string, type: string, data: Record<string, unknown>, within?: object): Promise<void> {
    return this.core.publish(plugin, type, data, within);
  }

  subscribe(plugin: string, topics: readonly string[], onEvent: (event: IPluginEventView) => void, options?: { after?: number; signal?: AbortSignal }): () => void {
    return this.core.subscribe(plugin, topics, onEvent, options);
  }
}
