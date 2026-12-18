import { definePlugin } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";

import { NOTES_PLUGIN, notesManifest } from "./Manifest";
import type { INotesOptions } from "./Manifest";

/** Example plugin `notes-data`: declares the collection `notes` through `ctx.data` (docs/PLUGIN_DATA.md). */
export default definePlugin<INotesOptions>({
  name: NOTES_PLUGIN,
  inject: ["data"],
  capabilities: [],
  async apply(ctx, options) {
    await dataOf(ctx as Context).collection(NOTES_PLUGIN, notesManifest(options ?? {}));
  },
});
