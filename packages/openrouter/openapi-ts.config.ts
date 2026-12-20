import { defineConfig } from "@hey-api/openapi-ts";

import { strictObjectResolver } from "./scripts/PostProcess.ts";

export function generatorConfig(input: string, output: string) {
  return defineConfig({
    input,
    output: { path: output, clean: true },
    plugins: [{ name: "zod", compatibilityVersion: 4, "~resolvers": { object: strictObjectResolver } }],
  });
}

export default generatorConfig(process.env.OPENROUTER_GEN_INPUT ?? "./spec/openapi.pruned.json", process.env.OPENROUTER_GEN_OUTPUT ?? "./.gen-raw");
