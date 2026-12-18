import { definePlugin } from "@agent-harness/kernel";
import { z } from "zod";

import { parseModelFiles } from "@agent-harness/core";
import { registerModels } from "./Register";

export const InlineOptionsSchema = z.strictObject({
  /** The labs file's content, as an object: `{ labs: [...] }`. */
  labs: z.record(z.string(), z.unknown()).default(() => ({ labs: [] })),
  /** The providers file's content, as an object: `{ providers: [...] }`. */
  providers: z.record(z.string(), z.unknown()).default(() => ({ providers: [] })),
  /** The user layer's content, as an object in the flat form (`{ models, providers, links }`), laid over the two. Optional. */
  user: z.record(z.string(), z.unknown()).optional(),
});
export type InlineOptions = z.input<typeof InlineOptionsSchema>;

/**
 * A catalogue given in the plugin's own options, in the two files' shapes (`config/model_labs.yaml`,
 * `config/model_providers.yaml`): the alternative to the files, for another set of models.
 */
export default definePlugin<InlineOptions>({
  name: "models-inline",
  inject: ["models"],
  capabilities: [],
  apply(ctx, raw) {
    const options = InlineOptionsSchema.parse(raw);
    // JSON is YAML: the files' parser reads the objects as they are
    const files = parseModelFiles(
      { text: JSON.stringify(options.labs), source: "models-inline labs" },
      { text: JSON.stringify(options.providers), source: "models-inline providers" },
      options.user === undefined ? undefined : { text: JSON.stringify(options.user), source: "models-inline user" },
    );
    registerModels(ctx, files);
  },
});
