import { definePlugin } from "@agent-harness/kernel";
import type { Context, IHarnessEntry } from "@agent-harness/kernel";

import type { AiHarnessCapabilities, IAiHarness } from "@agent-harness/agent";

/** Announced on the root context so a deployment (and a test) can watch the lifecycle of what a harness plugin built. */
export interface IHarnessLifecycle {
  /** The registry id of the plugin's harness. */
  readonly id: string;
  /** The harness's own name (`IAiHarness.name`). */
  readonly name: string;
}

declare module "@deepseek-ai/cordis" {
  interface Events {
    "harness/built"(event: IHarnessLifecycle): void;
    "harness/released"(event: IHarnessLifecycle): void;
  }
}

/** The options every harness plugin takes. */
export interface IHarnessPluginOptions {
  /** The id the harness is registered under (default: the harness's own name). */
  readonly id?: string;
  readonly version?: string;
  /** Options every `factory(options)` call starts from; the caller's own win. */
  readonly defaults?: Readonly<Record<string, unknown>>;
  /** The CLI to run instead of the binding's executable (a stub, a wrapper): `CliHarness`'s `command`. */
  readonly command?: readonly string[];
  /**
   * A CLI harness runs on the model the agent names (through the gateway or the CLI's own route), never on the CLI's own login.
   * `true` lets this row run a CLI as the person has it (its own login and settings): the agent's model is then not forwarded.
   * Off by default: a CLI that was not told a model refuses to be built.
   */
  readonly allowAmbientLogin?: boolean;
  /**
   * A `secret:` reference (for example `secret:env:XAI_API_KEY`) to an API key, for a harness that has an API-key route (Grok). It is
   * resolved through the secrets service when a turn starts, handed to the child's environment only, and never put in argv or logged.
   */
  readonly apiKeySecret?: string;
  /**
   * Antigravity only, OFF by default: a directory handed to `agy acp --gemini-dir <path>` (the CLI's own home). A path, never a secret.
   * When absent the flag is not added.
   */
  readonly geminiDir?: string;
}

/** The plain-data capabilities a registry entry carries (`needs` as a list: an entry is data, not a Set). */
export function capabilitiesData(capabilities: AiHarnessCapabilities): Readonly<Record<string, unknown>> {
  return { ...capabilities, needs: [...capabilities.needs] };
}

type Lease = { busy: number; closing: boolean; released: boolean };

/**
 * What the harnesses one plugin built are still using. Each built harness is watched: when the plugin goes away (unmounted,
 * replaced, its dependency lost) an idle harness is stopped at once and announced as released, while one that is
 * mid-turn finishes its turn first, so a session started before a swap is not cut off by it.
 */
export class HarnessLeases {
  private readonly leases = new Map<IAiHarness, Lease>();

  constructor(
    private readonly ctx: Context,
    private readonly id: string,
  ) {
    ctx.effect(() => () => this.closeAll());
  }

  /** Watch `harness` (the agent's own graph is `null` and holds nothing). */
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

  /** How many built harnesses are not yet released. */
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
  /** The plugin's name, and the harness's default registry id. */
  readonly name: string;
  readonly description: string;
  readonly capabilities: AiHarnessCapabilities;
  /** Builds the real harness (null: the agent's own graph) from the merged options. */
  build(options: Readonly<Record<string, unknown>>, plugin: IHarnessPluginOptions, requested: Readonly<Record<string, unknown>>): IAiHarness | null;
  /** True when a null harness is legitimate (our own loop); otherwise null means "prerequisites missing". */
  readonly own?: boolean;
}

/**
 * One harness as a plugin. It injects `harnesses` (required) and uses `models`, `providers`, `tools`, `skills` and `storage`
 * when present (`ctx.get`), handing them to the build as `options.services`, so a harness that wants them finds them without the
 * plugin being re-applied when they come and go.
 */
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
            // a harness that takes a secret reference (Grok's `apiKeySecret`) resolves it when its turn starts
            secrets: ctx.get("secrets"),
            tenant: ctx.get("tenant")?.tenant ?? "default",
          };
          // an ambient row decides its model itself (its defaults): the agent's is not forwarded to a CLI on its own login
          const { model: _agentModel, ...withoutModel } = call;
          const merged = { ...(options.defaults ?? {}), ...(options.allowAmbientLogin === true ? withoutModel : call), services };
          return leases.adopt(spec.build(merged, options, call));
        },
      };
      ctx.harnesses.register(id, entry as IHarnessEntry, ctx);
    },
  });
}
