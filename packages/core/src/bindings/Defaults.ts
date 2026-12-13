/**
 * The providers every process knows, and a client over them: `defaultClient()`.
 *
 * ```ts
 * const client = defaultClient(); // ollama, bedrock-eu, bedrock-us
 * const gpu = AiProviderSchema.parse({ id: "gpu", protocol: OLLAMA, connection: { base_url: "http://gpu:11434" } });
 * const other = defaultClient(undefined, { providers: [gpu] });
 * ```
 *
 * Bedrock describes its own models from their ids (`bedrock/Describe.ts`) and Ollama lists its own, so no model needs to
 * be written by hand: `bedrock-eu:global.anthropic.claude-sonnet-5-5` and `ollama:qwen3.5:9b` resolve as they are.
 * Credentials are the ambient AWS chain (`AWS_PROFILE`, a task role); nothing here reads a secret. Nothing is built until
 * a call needs it, so creating a client touches neither the network nor the environment beyond reading the variables
 * below.
 *
 * | Variable | Used for |
 * |---|---|
 * | `OLLAMA_BASE_URL` | the Ollama provider's host (default: the file's connection, `http://localhost:11434`) |
 * | `OLLAMA_CONTEXT_LENGTH` | the window asked of Ollama on every call (its own default is 4096) |
 * | `AGENT_HARNESS_MODEL_LABS` | the labs file (default `config/model_labs.yaml`: `models/File.ts`) |
 * | `AGENT_HARNESS_MODEL_PROVIDERS` | the providers file (default `config/model_providers.yaml`) |
 */

import type { AiClient } from "../Client";
import { AiReasoningEffort } from "../generation/Settings";
import { AiModelSource, AiProviderSchema } from "../models/Catalogue";
import type { AiProvider, AiProviderModel } from "../models/Catalogue";
import { BEDROCK_CONVERSE, OLLAMA, buildClient } from "./index";
import { enabledProviderModels, loadModelFiles } from "../models/File";
import type { ModelFiles } from "../models/File";

/** What Ollama does not declare. */
export const OLLAMA_OUTPUT_CEILING = 8192;
const BEDROCK: Readonly<Record<string, string>> = {
  "bedrock-eu": "eu-west-1",
  "bedrock-us": "us-east-1",
};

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

function builtInProviders(): AiProvider[] {
  return [
    AiProviderSchema.parse({
      id: "ollama",
      protocol: OLLAMA,
      connection: { base_url: "http://localhost:11434" },
      modelSource: AiModelSource.Discovered,
      modelDefaults: {
        output: { maxTokens: OLLAMA_OUTPUT_CEILING },
        // A local model thinks at length: off unless asked.
        defaults: { reasoning: AiReasoningEffort.Off },
      },
    }),
    ...Object.entries(BEDROCK).map(([id, region]) =>
      AiProviderSchema.parse({ id, protocol: BEDROCK_CONVERSE, connection: { region } }),
    ),
  ];
}

/**
 * The providers of this deployment: the ones in `model_providers.yaml`; a process with no such file has `ollama`,
 * `bedrock-eu` and `bedrock-us` built in. The OLLAMA_* variables apply to the Ollama provider. `files` is what
 * `loadModelFiles(environ)` found, when the caller already has it.
 */
export function defaultProviders(
  environ?: Readonly<Record<string, string | undefined>>,
  files: Pick<ModelFiles, "providers" | "providersPath"> = loadModelFiles(environ ?? process.env),
): AiProvider[] {
  const given = environ ?? process.env;
  // the file is the catalogue when there is one; the built-ins are for a process that has none
  const providers = files.providersPath === null ? builtInProviders() : files.providers;
  return providers.map((provider) => withOllamaEnvironment(provider, given));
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
