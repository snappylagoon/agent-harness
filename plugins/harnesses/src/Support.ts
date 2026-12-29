import { definePlugin } from "@agent-harness/plugin-sdk";
import { join } from "node:path";
import type { Context, IHarnessEntry } from "@agent-harness/plugin-sdk";

import type { AiHarnessCapabilities, IAiHarness } from "@agent-harness/plugin-sdk";

export interface IHarnessLifecycle {
  readonly id: string;
  readonly name: string;
}

declare module "@deepseek-ai/cordis" {
  interface Events {
    "harness/built"(event: IHarnessLifecycle): void;
    "harness/released"(event: IHarnessLifecycle): void;
  }
}

export interface IHarnessPluginOptions {
  readonly id?: string;
  readonly version?: string;
  readonly defaults?: Readonly<Record<string, unknown>>;
  readonly command?: readonly string[];
  readonly allowAmbientLogin?: boolean;
  readonly apiKeySecret?: string;
  readonly geminiDir?: string;
  /** App-private root for native harness state; the route scopes it to session/timeline/harness. */
  readonly stateDir?: string;
}

function safePathId(value: unknown): value is string {
  return typeof value === "string" && value !== "" && /^[A-Za-z0-9_-]+$/.test(value);
}

export function nativeHarnessStateDir(
  options: Readonly<Record<string, unknown>>,
  plugin: IHarnessPluginOptions,
  harness: string,
): string | null {
  const explicit = options.stateDir ?? options.state_dir;
  if (typeof explicit === "string" && explicit !== "") return explicit;
  if (typeof plugin.stateDir !== "string" || plugin.stateDir === "") return null;
  const session = options.agentHarnessSessionId;
  const timeline = options.agentHarnessTimelineId;
  return safePathId(session) && safePathId(timeline)
    ? join(plugin.stateDir, session, timeline, harness.replaceAll("-", "_"))
    : null;
}

export function capabilitiesData(capabilities: AiHarnessCapabilities): Readonly<Record<string, unknown>> {
  return { ...capabilities, needs: [...capabilities.needs] };
}

type Lease = { busy: number; closing: boolean; released: boolean };

export class HarnessLeases {
  private readonly leases = new Map<IAiHarness, Lease>();

  constructor(
    private readonly ctx: Context,
    private readonly id: string,
  ) {
    ctx.effect(() => () => this.closeAll());
  }

  adopt(harness: IAiHarness | null): IAiHarness | null {
    if (harness === null) {
      return null;
    }
    const lease: Lease = { busy: 0, closing: false, released: false };
    this.leases.set(harness, lease);
    const run = harness.run.bind(harness);
    (harness as { run: IAiHarness["run"] }).run = async (...args) => {
      lease.busy += 1;
      try {
        return await run(...args);
      } finally {
        lease.busy -= 1;
        if (lease.closing && lease.busy === 0) {
          this.release(harness, lease);
        }
      }
    };
    this.ctx.root.emit("harness/built", { id: this.id, name: harness.name });
    return harness;
  }

  get open(): number {
    return [...this.leases.values()].filter((lease) => !lease.released).length;
  }

  private closeAll(): void {
    for (const [harness, lease] of this.leases) {
      lease.closing = true;
      if (lease.busy === 0) {
        this.release(harness, lease);
      }
    }
  }

  private release(harness: IAiHarness, lease: Lease): void {
    if (lease.released) {
      return;
    }
    lease.released = true;
    (harness as { stop?: () => void }).stop?.();
    this.ctx.root.emit("harness/released", { id: this.id, name: harness.name });
  }
}

export interface IHarnessSpec {
  readonly name: string;
  readonly description: string;
  readonly capabilities: AiHarnessCapabilities;
  build(options: Readonly<Record<string, unknown>>, plugin: IHarnessPluginOptions, requested: Readonly<Record<string, unknown>>): IAiHarness | null;
  readonly own?: boolean;
}

export function harnessPlugin(spec: IHarnessSpec) {
  return definePlugin<IHarnessPluginOptions>({
    name: spec.name,
    inject: ["harnesses"],
    capabilities: [],
    apply(ctx, options = {}) {
      const id = options.id ?? spec.name;
      const leases = new HarnessLeases(ctx, id);
      const entry: IHarnessEntry<IAiHarness> = {
        ...(options.version === undefined ? {} : { version: options.version }),
        description: spec.description,
        capabilities: { ...capabilitiesData(spec.capabilities), own: spec.own === true },
        factory(call = {}) {
          const services = {
            models: ctx.get("models"),
            providers: ctx.get("providers"),
            tools: ctx.get("tools"),
            skills: ctx.get("skills"),
            storage: ctx.get("storage"),
            secrets: ctx.get("secrets"),
            tenant: ctx.get("tenant")?.tenant ?? "default",
          };
          const { model: _agentModel, ...withoutModel } = call;
          const merged = { ...(options.defaults ?? {}), ...(options.allowAmbientLogin === true ? withoutModel : call), services };
          return leases.adopt(spec.build(merged, options, call));
        },
      };
      ctx.harnesses.register(id, entry as IHarnessEntry, ctx);
    },
  });
}
