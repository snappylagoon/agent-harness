import { definePlugin } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";

import { NOTES_PLUGIN, notesManifest } from "./Manifest";
import type { INotesOptions } from "./Manifest";

export default definePlugin<INotesOptions>({
  name: NOTES_PLUGIN,
  inject: ["data"],
  capabilities: [],
  async apply(ctx, options) {
    await dataOf(ctx as Context).collection(NOTES_PLUGIN, notesManifest(options ?? {}));
  },
});
