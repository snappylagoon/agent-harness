import { definePlugin } from "@agent-harness/plugin-sdk";
import { z } from "zod";

import { locateModelFiles, readFiles } from "./Files";
import { ModelsFiles } from "./ModelsFiles";
import { registerModels } from "./Register";

export const CatalogueOptionsSchema = z.strictObject({
  labs: z.string().min(1).optional(),
  providers: z.string().min(1).optional(),
  user: z.string().min(1).optional(),
  watch: z.boolean().optional(),
});
export type CatalogueOptions = z.input<typeof CatalogueOptionsSchema>;

export default definePlugin<CatalogueOptions>({
  name: "models-catalogue",
  inject: ["models"],
  capabilities: [],
  apply(ctx, raw) {
    const options = CatalogueOptionsSchema.parse(raw ?? {});
    const paths = locateModelFiles(options);
    if (paths === null) {
      return;
    }
    const files = readFiles(paths);
    for (const warning of files.warnings) {
      console.warn(warning);
    }
    const service = new ModelsFiles(ctx, paths, files);
    let removes = registerModels(ctx, files);
    service.onChange((next) => {
      for (const remove of removes) {
        remove();
      }
      removes = registerModels(ctx, next);
    });
    service.follow(options.watch === true);
  },
});
