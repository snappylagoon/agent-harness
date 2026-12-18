import { definePlugin } from "@agent-harness/kernel";
import { z } from "zod";

import { locateModelFiles, readFiles } from "./Files";
import { ModelsFiles } from "./ModelsFiles";
import { registerModels } from "./Register";

export const CatalogueOptionsSchema = z.strictObject({
  /** The labs file. Default: AGENT_HARNESS_MODEL_LABS, config/model_labs.yaml, the copy by the source. */
  labs: z.string().min(1).optional(),
  /** The providers file. Default: AGENT_HARNESS_MODEL_PROVIDERS, config/model_providers.yaml, the copy by the source. */
  providers: z.string().min(1).optional(),
  /** The user layer's file (`models.user.yaml`), laid over the two. Default: AGENT_HARNESS_MODELS_USER. Nothing is created when it is absent. */
  user: z.string().min(1).optional(),
  /**
   * Follow the shipped files and the user file even when the kernel does not watch (`kernel.watch()`): the desktop app's engine never does,
   * and a hand edit of the user file should show. Default false: the kernel decides.
   */
  watch: z.boolean().optional(),
});
export type CatalogueOptions = z.input<typeof CatalogueOptionsSchema>;

/**
 * Loads the model files (`config/model_labs.yaml`, `config/model_providers.yaml` and the user layer `models.user.yaml` laid over them) into
 * the `models` registry, one entry per enabled offering, keyed by its address `<provider>:<wire id>` and carrying its key, lab, lab model,
 * the offering and its pricing. Swappable: a second catalogue plugin (`./Inline`) mounted in its place changes what resolves, and unmounting
 * this one removes its models. It provides the `modelsFiles` service: a write of the user file followed by `refresh()` shows in `models` (and
 * in the provider plugins) at once, with no watcher. While the kernel watches (`kernel.watch()`), or always with `watch: true`, an edit of a
 * file does the same: files that do not parse (or do not resolve) together are refused (`models/refused`) and the models of the last good
 * version keep serving.
 */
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
