import { definePlugin } from "@agent-harness/plugin-sdk";

import { DataService } from "./DataService";
import type { IDataOptions } from "./DataService";

export default definePlugin<IDataOptions>({
  name: "data",
  inject: ["storage"],
  capabilities: [],
  apply(ctx, options) {
    new DataService(ctx, options ?? {});
  },
});
