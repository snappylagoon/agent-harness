import { definePlugin } from "@agent-harness/kernel";

import { DataService } from "./DataService";
import type { IDataOptions } from "./DataService";

/**
 * Plugin `data`: provides `ctx.data`, the collections a plugin declares (docs/PLUGIN_DATA.md). It needs the `storage` seam.
 * Options are plain numbers (default ceilings for a collection whose manifest sets none).
 */
export default definePlugin<IDataOptions>({
  name: "data",
  inject: ["storage"],
  capabilities: [],
  apply(ctx, options) {
    new DataService(ctx, options ?? {});
  },
});
