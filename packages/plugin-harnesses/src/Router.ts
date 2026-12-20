import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IHarnessEntry } from "@agent-harness/kernel";

import { AiHarnessRegistry, aiHarnessCapabilities, type AiHarnessCapabilities, type IAiHarness } from "@agent-harness/agent";
import { HarnessRouteError } from "@agent-harness/plugin-harnesses/Errors";

export { HarnessRouteError };

declare module "@deepseek-ai/cordis" {
  interface Context {
    harnessRouter: HarnessRouter;
  }
}

export interface IRoutedHarness {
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

export class HarnessRouter extends Service {
  constructor(ctx: Context) {
    super(ctx, "harnessRouter");
  }

  ids(): string[] {
    return this.ctx.harnesses.ids();
  }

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

  async harnessFor(id: string, options: Readonly<Record<string, unknown>> = {}): Promise<IAiHarness | null> {
    const routed = this.route(id);
    const harness = await routed.entry.factory(options);
    if (harness === null && routed.entry.capabilities?.own !== true) {
      throw new HarnessRouteError(routed.id, `the harness "${routed.id}" is mounted but cannot be built: its prerequisites are missing`);
    }
    return harness;
  }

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

export default definePlugin({
  name: "harness-router",
  inject: ["harnesses"],
  capabilities: [],
  apply(ctx) {
    new HarnessRouter(ctx);
  },
});
