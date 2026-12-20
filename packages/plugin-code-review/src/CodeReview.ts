import { definePlugin, PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";

import { REVIEWER_AGENT_ID, reviewerAgentEntry } from "./Agent";
import { findingsManifest, gatesManifest, itemsManifest, reviewsManifest } from "./Manifest";
import { CODE_REVIEW_PLUGIN, REVIEW_TOOL, ReviewCollection } from "./Names";
import { reviewToolEntry } from "./Tool";
import type { Collections } from "./Store";

export interface ICodeReviewOptions {
  readonly prefix?: string;
}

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
