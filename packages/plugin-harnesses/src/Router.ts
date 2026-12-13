import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IHarnessEntry } from "@agent-harness/kernel";

import { AiHarnessRegistry } from "@agent-harness/agent/harness/Registry";
import { aiHarnessCapabilities } from "@agent-harness/agent/harness/Port";
import type { AiHarnessCapabilities, IAiHarness } from "@agent-harness/agent/harness/Port";
// by package name, not "./Errors": the router is bundled for reload, and a package import stays the host's one module, so
// `instanceof HarnessRouteError` holds for whoever catches it (a relative import would be a private copy in the bundle)
import { HarnessRouteError } from "@agent-harness/plugin-harnesses/Errors";

export { HarnessRouteError };

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Routes a request to a harness chosen by id from the `harnesses` registry. */
    harnessRouter: HarnessRouter;
  }
}

/** A harness chosen by id: what the registry says of it, and how to build one. */
export interface IRoutedHarness {
  /** The id it is registered under (`claude-code` and `claude_code` find the same entry). */
  readonly id: string;
  readonly entry: IHarnessEntry<IAiHarness>;
  readonly capabilities: AiHarnessCapabilities;
}

function capabilitiesOf(data: Readonly<Record<string, unknown>> | undefined): AiHarnessCapabilities {
  const needs = data?.needs;
  return aiHarnessCapabilities({
    ...(data as Partial<AiHarnessCapabilities> | undefined),
    needs: new Set(Array.isArray(needs) ? needs.map(String) : needs instanceof Set ? [...(needs as Set<string>)] : []),
  });
}

/**
 * The router: one lookup in the live `harnesses` registry per request, so what it reaches is whatever is mounted *now*. A
 * harness built earlier is the caller's and keeps running when its plugin is swapped; the next request reaches the new one.
 */
export class HarnessRouter extends Service {
  constructor(ctx: Context) {
    super(ctx, "harnessRouter");
  }

  /** The registered ids. */
  ids(): string[] {
    return this.ctx.harnesses.ids();
  }

  /** The entry for `id` (a hyphen and an underscore are the same: `claude-code` is `claude_code`); an unknown id is an error naming what is mounted. */
  route(id: string): IRoutedHarness {
    const registry = this.ctx.harnesses;
    const found = [id, id.replaceAll("-", "_"), id.replaceAll("_", "-")].find((candidate) => registry.has(candidate));
    if (found === undefined) {
      throw new HarnessRouteError(
        id,
        `no harness "${id}" is mounted (mounted: ${registry.ids().join(", ") || "none"}): its plugin is not mounted or was unmounted`,
      );
    }
    const entry = registry.require(found) as IHarnessEntry<IAiHarness>;
    return { id: found, entry, capabilities: capabilitiesOf(entry.capabilities) };
  }

  /**
   * The harness for `id`, built from `options`, for `new AiAgent(name, { harness })`. `null` is the agent's own graph (only
   * `agent-harness` answers so); a harness that cannot be built is an error, never a silent fall back to another.
   */
  async harnessFor(id: string, options: Readonly<Record<string, unknown>> = {}): Promise<IAiHarness | null> {
    const routed = this.route(id);
    const harness = await routed.entry.factory(options);
    if (harness === null && routed.entry.capabilities?.own !== true) {
      throw new HarnessRouteError(routed.id, `the harness "${routed.id}" is mounted but cannot be built: its prerequisites are missing`);
    }
    return harness;
  }

  /**
   * The same registry as the existing `AiHarnessRegistry` (what `registerHarnesses` fills), over what is mounted at this
   * moment, so code written against it keeps working while harnesses come from plugins.
   */
  legacyRegistry(): AiHarnessRegistry {
    const registry = new AiHarnessRegistry();
    for (const { id, entry } of this.ctx.harnesses.list()) {
      registry.register({
        name: id,
        description: entry.description ?? "",
        capabilities: capabilitiesOf(entry.capabilities),
        build: (options) => {
          const built = entry.factory(options);
          if (built instanceof Promise) {
            throw new HarnessRouteError(id, `the harness "${id}" builds asynchronously: use the router's harnessFor`);
          }
          return built as IAiHarness | null;
        },
      });
    }
    return registry;
  }
}

/** The router plugin: provides `harnessRouter` over the `harnesses` registry. */
export default definePlugin({
  name: "harness-router",
  inject: ["harnesses"],
  apply(ctx) {
    new HarnessRouter(ctx);
  },
});
