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

/**
 * The value a secret reference names: the `secrets` seam when it is mounted (asked at each use), else the process environment
 * (`secret:env:NAME`), as every plugin that reads one does. A `credential_ref` is a name; the binding resolves it per call and keeps nothing.
 */
export function secretResolverOf(ctx: Context): SecretResolver {
  return async (reference) => {
    const seam = ctx.get("secrets")?.store as { resolve(ref: string, scope: { tenant: string; callerId: null }): Promise<string> } | undefined;
    if (seam !== undefined) {
      return await seam.resolve(reference, { tenant: ctx.get("tenant")?.tenant ?? "default", callerId: null });
    }
    return await envSecretResolver(reference);
  };
}

/**
 * Register a `providers` entry for EACH enabled provider row (of `model_providers.yaml`, with the user layer laid over it; a process with no
 * such file has the built-ins `defaultProviders` names) whose `protocol` is one of `protocols`, built from the row's `connection`. Nothing is
 * built until a call needs the binding. The files are read through the `modelsFiles` service when the models plugin provides it, so a write
 * of the user file followed by its `refresh()` (or a followed edit) reaches the providers at once: they are registered again from the new
 * files, and a bad edit is refused by the service (the last good version keeps serving). Without the service the files are read here, once.
 * `extraDeps` is what the host adds beside the secrets resolver (the local transcriber, found lazily).
 * `connection`, when given, is the schema of the row's `connection`: a row that does not fit it is refused, naming the provider.
 */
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

/** What a plugin row of a provider plugin holds: only `module` and `enabled`; where a provider is served is the `connection` of its row. */
export const ProviderPluginOptionsSchema = z.strictObject({});

/**
 * A provider plugin for one protocol: `name`, the `protocol` it serves, the schema of its rows' `connection` (snake_case wire
 * names) and what a row is called in a listing.
 */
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

/** The protocols and the default endpoint the HTTP provider plugins name, from the one place core spells them. */
export const HttpProtocol = { OpenAi: OPENAI, OpenRouter: OPENROUTER, AnthropicMessages: ANTHROPIC_MESSAGES, GeminiGenerateContent: GEMINI_GENERATE_CONTENT } as const;
export const DEFAULT_OPENAI_BASE_URL = OPENAI_BASE_URL;
