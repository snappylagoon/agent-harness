import { defineConfig } from "@hey-api/openapi-ts";

import { strictObjectResolver } from "./scripts/PostProcess.ts";

/**
 * The raw generator step. scripts/Generate.ts prepares the spec (PostProcess.prepareSpec), runs this
 * into a temp folder and finalizes the text into src/generated. Only the zod plugin is used: types
 * come from z.input / z.infer, so no types.gen.ts exists.
 */
export function generatorConfig(input: string, output: string) {
  return defineConfig({
    input,
    output: { path: output, clean: true },
    plugins: [{ name: "zod", compatibilityVersion: 4, "~resolvers": { object: strictObjectResolver } }],
  });
}

// The generator also discovers this file by name, so the paths can be overridden from the environment (Generate.ts does).
export default generatorConfig(process.env.OPENROUTER_GEN_INPUT ?? "./spec/openapi.pruned.json", process.env.OPENROUTER_GEN_OUTPUT ?? "./.gen-raw");
