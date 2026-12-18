import { definePlugin } from "@agent-harness/kernel";
import { z } from "zod";

import { OLLAMA } from "@agent-harness/core/bindings/index";
import { serveProtocols } from "./Serve";

/** A plugin row is just `module` and `enabled`: the host and window are the `connection` of the provider row (and OLLAMA_BASE_URL, OLLAMA_CONTEXT_LENGTH). */
export const OllamaOptionsSchema = z.strictObject({});
export type OllamaOptions = z.input<typeof OllamaOptionsSchema>;

/**
 * The Ollama binding as one `providers` entry per provider row of `config/model_providers.yaml` with protocol `ollama`. Its
 * models are discovered from the server (`model_source: discovered`), so none are registered; what the server does not declare
 * comes from the row's `model_defaults`.
 */
export default definePlugin<OllamaOptions>({
  name: "provider-ollama",
  inject: ["providers"],
  capabilities: [],
  apply(ctx, raw) {
    OllamaOptionsSchema.parse(raw ?? {});
    serveProtocols(ctx, [OLLAMA], () => "Ollama");
  },
});
