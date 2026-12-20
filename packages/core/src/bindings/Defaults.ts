
import type { AiClient } from "../Client";
import { AiProviderSchema } from "../models/Catalogue";
import type { AiProvider, AiProviderModel } from "../models/Catalogue";
import { OLLAMA, buildClient } from "./index";
import { enabledProviderModels, loadModelFiles } from "../models/File";
import type { ModelFiles } from "../models/File";

export const OLLAMA_OUTPUT_CEILING = 8192;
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
  return buildClient({
    providers: merged.values(),
    providerModels: [...enabledProviderModels(files), ...providerModels],
    labs: files.labs,
    labModels: files.labModels,
  });
}

let shared: AiClient | null = null;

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
