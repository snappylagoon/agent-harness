import { dataOf, definePlugin } from "@agent-harness/plugin-sdk";
import type { Context } from "@agent-harness/plugin-sdk";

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
