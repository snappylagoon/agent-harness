import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { definePlugin } from "@agent-harness/plugin-sdk";
import { parseAnthropicModels } from "@agent-harness/plugin-sdk";
import type { DiscoveredAnthropicModel, DiscoveredModelCache } from "@agent-harness/plugin-sdk";
import { z } from "zod";

import { AnthropicConnectionSchema } from "./Connection";
import { HttpProtocol, serveProtocols } from "./Serve";

export const AnthropicOptionsSchema = z.strictObject({
  modelsCacheDir: z.string().min(1).optional(),
});
export type AnthropicOptions = z.infer<typeof AnthropicOptionsSchema>;

export function fileModelsCache(dir: string): DiscoveredModelCache {
  const pathOf = (providerId: string): string => join(dir, `${providerId}-models.json`);
  return {
    read(providerId): readonly DiscoveredAnthropicModel[] {
      try {
        return parseAnthropicModels(JSON.parse(readFileSync(pathOf(providerId), "utf8")));
      } catch {
        return [];
      }
    },
    write(providerId, models): void {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const filePath = pathOf(providerId);
      const payload = {
        data: models.map((model) => ({
          id: model.id,
          ...(model.displayName === undefined ? {} : { display_name: model.displayName }),
          ...(model.maxInputTokens === undefined ? {} : { max_input_tokens: model.maxInputTokens }),
          ...(model.maxOutputTokens === undefined ? {} : { max_tokens: model.maxOutputTokens, max_output_tokens: model.maxOutputTokens }),
          // What a probe found stays in the file: discovery reads it back to offer reasoning, and a write without it would erase it.
          ...(model.capabilities === undefined ? {} : { capabilities: model.capabilities }),
        })),
      };
      const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      try {
        writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        renameSync(tmp, filePath);
      } catch (err) {
        try {
          rmSync(tmp, { force: true });
        } catch {
          // ignore cleanup error
        }
        throw err;
      }
    },
  };
}

export default definePlugin<z.input<typeof AnthropicOptionsSchema>>({
  name: "provider-anthropic",
  inject: ["providers"],
  capabilities: [],
  apply(ctx, raw) {
    const options = AnthropicOptionsSchema.parse(raw ?? {});
    const extraDeps = options.modelsCacheDir === undefined ? {} : { modelsCache: fileModelsCache(options.modelsCacheDir) };
    serveProtocols(ctx, [HttpProtocol.AnthropicMessages], () => "Anthropic Messages", AnthropicConnectionSchema, extraDeps);
  },
});
