import { aiToolCompleted } from "@agent-harness/agent";
import { PluginCapability, definePlugin, registerHook, registerTurnTools } from "@agent-harness/kernel";

import { SampleIds } from "../../../packages/plugin-capability-sample/src/Names";
import { sampleScrub } from "../../../packages/plugin-capability-sample/src/Scrub";

// The behaviour of the capability sample as a path row (trust user, so every grant is an explicit operator allow and the safe mode and the global
// kill refuse it): a post_tool_use gate that scrubs the sample's token shape, and one turn tool. It has no data collection, to stay small.
// The gate waits for `globalThis.capSamplePathLatch` when a test sets it (a hook still in flight); its handler never throws.
export const PATH_PLUGIN = "capability-sample-path";
export const PATH_TOOL = "sample_path_note";
export const PATH_LATCH_KEY = "capSamplePathLatch";
export const PATH_CAPABILITIES = [PluginCapability.HooksGate, PluginCapability.TurnTools] as const;
/** What a gate that was held answers; a test checks that it never reaches the output once the plugin is gone. */
export const PATH_LATE_OUTPUT = "late-answer";

const g = globalThis as Record<string, unknown>;

export default definePlugin({
  name: PATH_PLUGIN,
  inject: ["hooks", "turnTools"],
  capabilities: [...PATH_CAPABILITIES],
  apply(ctx) {
    registerHook(ctx, {
      id: SampleIds.Hook,
      event: "post_tool_use",
      kind: "gate",
      matcher: SampleIds.HookMatcher,
      handler: (async (payload: unknown) => {
        try {
          const latch = g[PATH_LATCH_KEY];
          if (latch instanceof Promise) {
            await latch;
            return { decision: "allow", modified_output: PATH_LATE_OUTPUT };
          }
          const response = (payload as { tool_response?: unknown }).tool_response;
          const scrubbed = typeof response === "string" ? sampleScrub(response) : null;
          return scrubbed === null ? undefined : { decision: "allow", modified_output: scrubbed.text };
        } catch {
          return undefined;
        }
      }) as never,
    });
    registerTurnTools(ctx, {
      id: SampleIds.TurnTools,
      list: () => [{ name: PATH_TOOL, description: "A note tool of the path-row copy.", access: "write", skill: null }] as never,
      factory: async () => ({ tools: { tools: async () => [], invoke: async () => aiToolCompleted("{}") } as never }),
    });
  },
});
