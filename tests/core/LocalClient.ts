import { join } from "node:path";

import { buildClient } from "@agent-harness/core/bindings/index";
import type { AiClient } from "@agent-harness/core/Client";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { MODEL_LABS_ENV, MODEL_PROVIDERS_ENV, enabledProviderModels, loadModelFiles } from "@agent-harness/core/models/File";

const CONFIG = join(import.meta.dir, "..", "..", "config");

/** A client over the shipped catalogue (provider `local`, model `whisper-tiny`), with the given port, if any, as the local transcriber. */
export function localClient(port?: LocalTranscriber): AiClient {
  const files = loadModelFiles({ [MODEL_LABS_ENV]: join(CONFIG, "model_labs.yaml"), [MODEL_PROVIDERS_ENV]: join(CONFIG, "model_providers.yaml") });
  return buildClient({
    providers: files.providers,
    providerModels: enabledProviderModels(files),
    labs: files.labs,
    labModels: files.labModels,
    ...(port === undefined ? {} : { deps: { localTranscriber: port } }),
  });
}
