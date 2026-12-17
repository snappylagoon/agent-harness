import { definePlugin } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";

import { findingsManifest, itemsManifest, reviewsManifest } from "./Manifest";
import { CODE_REVIEW_PLUGIN, REVIEW_TOOL, ReviewCollection } from "./Names";
import { reviewToolEntry } from "./Tool";
import type { Collections } from "./Store";

/** Options are plain data (docs/BUNDLE_CONTRACT.md). */
export interface ICodeReviewOptions {
  /** Put before the tool's registry id. */
  readonly prefix?: string;
}

/**
 * Plugin `code-review` (docs/CODE_REVIEW.md): declares the collections `reviews`, `items` and `findings` through `ctx.data` and
 * registers the tool `review`. It runs no git and calls no model: a reviewing agent reads the code with its own tools and keeps
 * the record here. The collections are open to the public API (`plugin_data.*`) when the `data` row lists them in `apiAllow`.
 */
export default definePlugin<ICodeReviewOptions>({
  name: CODE_REVIEW_PLUGIN,
  inject: ["data", "tools"],
  data: { collections: [ReviewCollection.Reviews, ReviewCollection.Items, ReviewCollection.Findings] },
  async apply(ctx, options) {
    const data = dataOf(ctx as Context);
    const collections: Collections = {
      reviews: await data.collection(CODE_REVIEW_PLUGIN, reviewsManifest()),
      items: await data.collection(CODE_REVIEW_PLUGIN, itemsManifest()),
      findings: await data.collection(CODE_REVIEW_PLUGIN, findingsManifest()),
    };
    ctx.tools.register(`${options?.prefix ?? ""}${REVIEW_TOOL}`, reviewToolEntry(() => collections), ctx);
  },
});
