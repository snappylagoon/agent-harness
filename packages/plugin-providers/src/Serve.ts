import { definePlugin } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { z } from "zod";

import { defaultProviders } from "@agent-harness/core/bindings/Defaults";
import { ANTHROPIC_MESSAGES, GEMINI_GENERATE_CONTENT, OPENAI, OPENAI_BASE_URL, OPENROUTER, bindingFor, envSecretResolver, type BindingDeps, type SecretResolver } from "@agent-harness/core/bindings/index";
import { EMPTY_MODEL_FILES } from "@agent-harness/core/models/File";
import type { ModelFiles } from "@agent-harness/core";
import { locateModelFiles, readFiles } from "@agent-harness/plugin-models/Files";
import type { ModelsFiles } from "@agent-harness/plugin-models/ModelsFiles";
import { bindingEntry } from "./Entry";

export function secretResolverOf(ctx: Context): SecretResolver {
  return async (reference) => {
    const seam = ctx.get("secrets")?.store as { resolve(ref: string, scope: { tenant: string; callerId: null }): Promise<string> } | undefined;
    if (seam !== undefined) {
      return await seam.resolve(reference, { tenant: ctx.get("tenant")?.tenant ?? "default", callerId: null });
    }
    return await envSecretResolver(reference);
  };
}

export function serveProtocols(
  ctx: Context,
  protocols: readonly string[],
  describe: (connection: Readonly<Record<string, unknown>>) => string,
  connection?: z.ZodType,
  extraDeps: BindingDeps = {},
): void {
  const service = ctx.get("modelsFiles" as never) as ModelsFiles | undefined;
  const resolveSecret = secretResolverOf(ctx);
  let removes: (() => void)[] = [];
  const register = (files: ModelFiles): void => {
    for (const remove of removes) {
      remove();
    }
    removes = [];
    for (const provider of defaultProviders(undefined, files)) {
      if (provider.enabled && protocols.includes(provider.protocol)) {
        if (connection !== undefined) {
          const checked = connection.safeParse(provider.connection);
          if (!checked.success) {
            throw new Error(`provider '${provider.id}' (${provider.protocol}): connection ${checked.error.message}`);
          }
        }
        removes.push(ctx.providers.register(provider.id, bindingEntry(provider, () => bindingFor(provider, { deps: { resolveSecret, ...extraDeps } }), describe(provider.connection)), ctx));
      }
    }
  };
  if (service !== undefined) {
    register(service.current());
    ctx.effect(() => service.onChange(register));
    return;
  }
  const paths = locateModelFiles();
  register(paths === null ? EMPTY_MODEL_FILES : readFiles(paths));
}

export const ProviderPluginOptionsSchema = z.strictObject({});

export function defineProviderPlugin(spec: {
  readonly name: string;
  readonly protocol: string;
  readonly connection: z.ZodType;
  readonly describe: (connection: Readonly<Record<string, unknown>>) => string;
}) {
  return definePlugin<z.input<typeof ProviderPluginOptionsSchema>>({
    name: spec.name,
    inject: ["providers"],
    capabilities: [],
    apply(ctx, raw) {
      ProviderPluginOptionsSchema.parse(raw ?? {});
      serveProtocols(ctx, [spec.protocol], spec.describe, spec.connection);
    },
  });
}

export const HttpProtocol = { OpenAi: OPENAI, OpenRouter: OPENROUTER, AnthropicMessages: ANTHROPIC_MESSAGES, GeminiGenerateContent: GEMINI_GENERATE_CONTENT } as const;
export const DEFAULT_OPENAI_BASE_URL = OPENAI_BASE_URL;
