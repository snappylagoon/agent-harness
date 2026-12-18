import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";

import { REVIEWER_AGENT_ID, reviewerAgentEntry } from "./Agent";
import { findingsManifest, gatesManifest, itemsManifest, reviewsManifest } from "./Manifest";
import { CODE_REVIEW_PLUGIN, REVIEW_TOOL, ReviewCollection } from "./Names";
import { reviewToolEntry } from "./Tool";
import type { Collections } from "./Store";

/** Options are plain data (docs/BUNDLE_CONTRACT.md). */
export interface ICodeReviewOptions {
  /** Put before the registry id of the tool and of the agent. */
  readonly prefix?: string;
}

/**
 * Plugin `code-review` (docs/CODE_REVIEW.md): declares the collections `reviews`, `items`, `findings` and `gates` through `ctx.data` and
 * registers the tool `review` and the agent `pr-reviewer`. It runs no git and calls no model: a reviewing agent reads the code with its own tools and keeps
 * the record here. The collections are open to the public API (`plugin_data.*`) when the `data` row lists them in `apiAllow`.
 */
export default definePlugin<ICodeReviewOptions>({
  name: CODE_REVIEW_PLUGIN,
  inject: ["data", "tools", "agents"],
  capabilities: [PluginCapability.ContributeTools, PluginCapability.ContributeAgents],
  data: { collections: [ReviewCollection.Reviews, ReviewCollection.Items, ReviewCollection.Findings, ReviewCollection.Gates] },
  async apply(ctx, options) {
    const data = dataOf(ctx as Context);
    const collections: Collections = {
      reviews: await data.collection(CODE_REVIEW_PLUGIN, reviewsManifest()),
      items: await data.collection(CODE_REVIEW_PLUGIN, itemsManifest()),
      findings: await data.collection(CODE_REVIEW_PLUGIN, findingsManifest()),
      gates: await data.collection(CODE_REVIEW_PLUGIN, gatesManifest()),
    };
    ctx.tools.register(`${options?.prefix ?? ""}${REVIEW_TOOL}`, reviewToolEntry(() => collections), ctx);
    ctx.agents.register(`${options?.prefix ?? ""}${REVIEWER_AGENT_ID}`, reviewerAgentEntry(), ctx);
  },
});
