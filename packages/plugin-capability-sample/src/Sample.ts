import { HookDecisionKind } from "@agent-harness/agent";
import { definePlugin, registerHook } from "@agent-harness/kernel";

import { SAMPLE_CAPABILITIES, SampleIds, SamplePlugin } from "./Names";
import { sampleScrub } from "./Scrub";

// The capability sample plugin (docs/PLUGIN_CAPABILITIES.md). This file grows one seam at a time: the hook now, the data collection,
// the per-turn tool and the plugin events in the next steps. `capabilities` is exact: it lists all of them from the start.

/** Seam 1: a `post_tool_use` gate that scrubs the `acme_tok_` secret shape that core does not know. It never throws and never prints the token. */
function registerScrubHook(ctx: Parameters<typeof registerHook>[0]): void {
  registerHook(ctx, {
    id: SampleIds.Hook,
    event: "post_tool_use",
    kind: "gate",
    matcher: SampleIds.HookMatcher,
    handler: (payload) => {
      try {
        const response = (payload as { tool_response?: unknown }).tool_response;
        if (typeof response !== "string") {
          return undefined;
        }
        const scrubbed = sampleScrub(response);
        if (scrubbed === null) {
          return undefined;
        }
        return { decision: HookDecisionKind.Allow, reason: `scrubbed ${scrubbed.hits} acme_tok_ token(s)`, modified_output: scrubbed.text };
      } catch {
        return undefined;
      }
    },
  });
}

export default definePlugin({
  name: SamplePlugin.Name,
  inject: ["hooks"],
  capabilities: [...SAMPLE_CAPABILITIES],
  apply(ctx) {
    registerScrubHook(ctx);
  },
});
