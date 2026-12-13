/**
 * A client over the deployment's model files. The shipped catalogue enables DeepSeek direct and OpenRouter only.
 * An installation without model files has no implicit providers; callers may pass explicit providers and offerings.
 * All provider bindings remain available to explicit configurations. Credentials resolve the configured secret references.
 * AGENT_HARNESS_MODEL_LABS and AGENT_HARNESS_MODEL_PROVIDERS select the files; OLLAMA_* overrides still apply to an explicitly
 * configured Ollama provider. Nothing is built until a call needs it.
 */

import type { AiClient } from "../Client";
import { AiProviderSchema } from "../models/Catalogue";
import type { AiProvider, AiProviderModel } from "../models/Catalogue";
import { OLLAMA, buildClient } from "./index";
import { enabledProviderModels, loadModelFiles } from "../models/File";
import type { ModelFiles } from "../models/File";

/** What Ollama does not declare. */
export const OLLAMA_OUTPUT_CEILING = 8192;
/**
 * The OLLAMA_* variables over an Ollama provider called `ollama`: its host (`OLLAMA_BASE_URL`) and the window asked of it
 * (`OLLAMA_CONTEXT_LENGTH`). Set, they replace what `model_providers.yaml` says; unset, the file's connection stands.
 */
export function withOllamaEnvironment(
  provider: AiProvider,
  environ: Readonly<Record<string, string | undefined>> = process.env,
): AiProvider {
  if (provider.protocol !== OLLAMA || provider.id !== "ollama") {
    return provider;
  }
  const baseUrl = environ["OLLAMA_BASE_URL"];
  const contextLength = environ["OLLAMA_CONTEXT_LENGTH"];
  if (!baseUrl && !contextLength) {
    return provider;
  }
  return AiProviderSchema.parse({
    ...provider,
    connection: {
      ...provider.connection,
      ...(baseUrl ? { base_url: baseUrl } : {}),
      ...(contextLength ? { context_tokens: Number.parseInt(contextLength, 10) } : {}),
    },
  });
}

/** The providers of this deployment, with no implicit discovery or AWS fallback when its files are absent. */
export function defaultProviders(
  environ?: Readonly<Record<string, string | undefined>>,
  files: Pick<ModelFiles, "providers" | "providersPath"> = loadModelFiles(environ ?? process.env),
): AiProvider[] {
  const given = environ ?? process.env;
  return files.providers.map((provider) => withOllamaEnvironment(provider, given));
}

function build(
  environ: Readonly<Record<string, string | undefined>> | undefined,
  providers: Iterable<AiProvider>,
  providerModels: Iterable<AiProviderModel>,
): AiClient {
  const files = loadModelFiles(environ ?? process.env);
  const merged = new Map<string, AiProvider>(defaultProviders(environ, files).map((p) => [p.id, p]));
  for (const provider of providers) {
    merged.set(provider.id, provider);
  }
  // the files first: a model the caller passes for the same address replaces its row
  return buildClient({
    providers: merged.values(),
    providerModels: [...enabledProviderModels(files), ...providerModels],
    labs: files.labs,
    labModels: files.labModels,
  });
}

let shared: AiClient | null = null;

/**
 * `buildClient` over `defaultProviders(environ)` and whatever is passed: more providers, or ones that replace a default
 * by id, and models a provider cannot describe. With no arguments, one client is shared per process.
 */
export function defaultClient(
  environ?: Readonly<Record<string, string | undefined>>,
  options: { readonly providers?: Iterable<AiProvider>; readonly providerModels?: Iterable<AiProviderModel> } = {},
): AiClient {
  const providers = [...(options.providers ?? [])];
  const providerModels = [...(options.providerModels ?? [])];
  if (environ === undefined && providers.length === 0 && providerModels.length === 0) {
    shared ??= build(undefined, [], []);
    return shared;
  }
  return build(environ, providers, providerModels);
}
