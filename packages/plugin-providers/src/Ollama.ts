import { definePlugin } from "@agent-harness/kernel";
import { z } from "zod";

import { OLLAMA } from "@agent-harness/core/bindings/index";
import { serveProtocols } from "./Serve";

export const OllamaOptionsSchema = z.strictObject({});
export type OllamaOptions = z.input<typeof OllamaOptionsSchema>;

export default definePlugin<OllamaOptions>({
  name: "provider-ollama",
  inject: ["providers"],
  capabilities: [],
  apply(ctx, raw) {
    OllamaOptionsSchema.parse(raw ?? {});
    serveProtocols(ctx, [OLLAMA], () => "Ollama");
  },
});
