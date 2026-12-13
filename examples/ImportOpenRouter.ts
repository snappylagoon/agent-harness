import { z } from "zod";

// Print a model card and an offering, in the shape of config/model_labs.yaml and config/model_providers.yaml, from OpenRouter's
// PUBLIC catalogue (no key, no account; nothing of this machine is sent: the two requests below carry only the model id in the path).
//
//   bun examples/ImportOpenRouter.ts <openrouter model id> [--provider <our provider id>] [--lab <lab id>] [--tag <endpoint tag>]
//   bun examples/ImportOpenRouter.ts meta-llama/llama-3.3-70b-instruct --provider bedrock-eu
//
// What it asks (first-party openrouter.ai only):
//   GET https://openrouter.ai/api/v1/models                           (then /api/v1/embeddings/models when the model is not there)
//   GET https://openrouter.ai/api/v1/models/{author}/{slug}/endpoints
//
// Fetching and mapping are apart: `cardOf` and `offeringOf` take the parsed JSON and return plain objects, and are tested offline
// against the real examples of docs/specs/research/openrouter-model-card.md (tests/fixtures/openrouter/). The output is a starting
// point to read and edit: the offering's `id` is the model id, which is the wire id on OpenRouter and probably not on your
// provider; a price here is OpenRouter's for that endpoint, not necessarily your provider's; the card's embedding
// dimensions are not in the standard's card, so they are left for you to add.

const BASE = "https://openrouter.ai/api/v1";
const MODEL_ID = /^[A-Za-z0-9._~-]+\/[A-Za-z0-9._~:-]+$/;
const INPUT_ORDER = ["text", "image", "file", "audio", "video"];

const Loose = z.looseObject({});
const NullableString = z.string().nullable().optional();
const Modalities = z.array(z.union([z.string(), Loose]));

const ModelSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: NullableString,
  context_length: z.number().nullable().optional(),
  architecture: z.looseObject({
    input_modalities: z.array(z.string()),
    output_modalities: z.array(z.string()),
    tokenizer: NullableString,
    instruct_type: NullableString,
  }),
  // the embedding list's typed arrays
  input_modalities: Modalities.optional(),
  output_modalities: Modalities.optional(),
  top_provider: z
    .looseObject({ max_completion_tokens: z.number().nullable().optional(), is_moderated: z.boolean().optional() })
    .optional(),
  supported_parameters: z.array(z.string()).optional(),
  default_parameters: z.record(z.string(), z.union([z.number(), z.null()])).nullable().optional(),
  reasoning: z
    .looseObject({
      mandatory: z.boolean().optional(),
      default_enabled: z.boolean().optional(),
      supported_efforts: z.array(z.string()).nullable().optional(),
      default_effort: NullableString,
      supports_max_tokens: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  expiration_date: NullableString,
  knowledge_cutoff: NullableString,
});
export type OpenRouterModel = z.infer<typeof ModelSchema>;

const EndpointSchema = z.looseObject({
  name: z.string().optional(),
  context_length: z.number().nullable().optional(),
  pricing: z.record(z.string(), z.unknown()),
  provider_name: NullableString,
  tag: NullableString,
  service_tier: NullableString,
  quantization: NullableString,
  max_completion_tokens: z.number().nullable().optional(),
  max_prompt_tokens: z.number().nullable().optional(),
  supported_parameters: z.array(z.string()).optional(),
  supports_implicit_caching: z.boolean().optional(),
});
export type OpenRouterEndpoint = z.infer<typeof EndpointSchema>;

const EndpointsSchema = z.looseObject({ endpoints: z.array(EndpointSchema) });

type Plain = Record<string, unknown>;

function without(value: Plain): Plain {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== null));
}

function inOrder(names: readonly string[]): string[] {
  const known = INPUT_ORDER.filter((name) => names.includes(name));
  return [...known, ...names.filter((name) => !INPUT_ORDER.includes(name))];
}

/** The part of an id before the slash: the lab. */
export function authorOf(id: string): string {
  return id.slice(0, id.indexOf("/"));
}

/** The part of an id after the slash, which is the card's id. */
export function slugOf(id: string): string {
  return id.slice(id.indexOf("/") + 1);
}

/** The lab's display name: what precedes the colon in the model's name (`Meta: Llama 3.3 70B Instruct` -> `Meta`), else the id. */
export function labNameOf(model: OpenRouterModel): string {
  const colon = model.name.indexOf(":");
  return colon > 0 ? model.name.slice(0, colon).trim() : authorOf(model.id);
}

function typedOrPlain(typed: z.infer<typeof Modalities> | undefined, plain: readonly string[]): unknown[] {
  return typed !== undefined && typed.length > 0 ? [...typed] : inOrder(plain);
}

/**
 * The card for `model` (one element of `data` of `/api/v1/models`): provider-free. Its price is NOT carried: the standard's
 * model-level price is an aggregate of its endpoints, so a price belongs on the offering (decision 5 of
 * docs/specs/MODEL_CATALOGUE_PLAN.md). Throws on a response that is not a model.
 */
export function cardOf(raw: unknown): Plain {
  const model = ModelSchema.parse(raw);
  const defaults = Object.fromEntries(Object.entries(model.default_parameters ?? {}).filter(([, value]) => value !== null));
  const reasoning = model.reasoning;
  return without({
    id: slugOf(model.id),
    name: model.name,
    description: model.description ?? undefined,
    context_length: model.context_length ?? undefined,
    architecture: without({
      input_modalities: typedOrPlain(model.input_modalities, model.architecture.input_modalities),
      output_modalities: typedOrPlain(model.output_modalities, model.architecture.output_modalities),
      tokenizer: model.architecture.tokenizer ?? undefined,
      instruct_type: model.architecture.instruct_type ?? undefined,
    }),
    top_provider:
      model.top_provider === undefined
        ? undefined
        : without({
            max_completion_tokens: model.top_provider.max_completion_tokens ?? undefined,
            is_moderated: model.top_provider.is_moderated,
          }),
    supported_parameters: model.supported_parameters ?? [],
    default_parameters: Object.keys(defaults).length === 0 ? undefined : defaults,
    reasoning:
      reasoning === null || reasoning === undefined
        ? undefined
        : without({
            mandatory: reasoning.mandatory,
            default_enabled: reasoning.default_enabled,
            supported_efforts: reasoning.supported_efforts ?? undefined,
            default_effort: reasoning.default_effort ?? undefined,
            supports_max_tokens: reasoning.supports_max_tokens,
          }),
    expiration_date: model.expiration_date ?? undefined,
    knowledge_cutoff: model.knowledge_cutoff ?? undefined,
  });
}

/** The endpoints of a `/models/{author}/{slug}/endpoints` response (its `data`, or the object inside it). */
export function endpointsOf(raw: unknown): OpenRouterEndpoint[] {
  const inner = z.looseObject({ data: z.unknown() }).safeParse(raw);
  const body = inner.success && inner.data.data !== undefined ? inner.data.data : raw;
  return EndpointsSchema.parse(body).endpoints;
}

/** The embedding card's missing piece: the standard's card carries no vector dimensions. */
export function missingDimensions(card: Plain): boolean {
  const architecture = card["architecture"] as { output_modalities?: unknown[] } | undefined;
  return (architecture?.output_modalities ?? []).some((entry) => {
    if (entry === "embeddings") {
      return true;
    }
    const typed = entry as { type?: string; supported_parameters?: Record<string, unknown> };
    return typed.type === "embeddings" && typed.supported_parameters?.["dimensions"] === undefined;
  });
}

/**
 * One offering for `endpoint`. `id` is the wire id (the model id here: on OpenRouter it is what the API is called with; set
 * it to what YOUR provider takes), `labModel` is `<lab>/<card id>`. A `discount` of zero is left out, and `pricing` keeps the
 * standard's keys and `overrides` as they are.
 */
export function offeringOf(
  raw: unknown,
  options: { readonly id: string; readonly labModel: string; readonly key?: string },
): Plain {
  const endpoint = EndpointSchema.parse(raw);
  const { discount, ...prices } = endpoint.pricing;
  return without({
    id: options.id,
    lab_model: options.labModel,
    key: options.key,
    context_length: endpoint.context_length ?? undefined,
    max_completion_tokens: endpoint.max_completion_tokens ?? undefined,
    max_prompt_tokens: endpoint.max_prompt_tokens ?? undefined,
    supported_parameters: endpoint.supported_parameters,
    pricing: prices,
    discount: typeof discount === "number" && discount > 0 ? discount : undefined,
    quantization: endpoint.quantization ?? undefined,
    service_tier: endpoint.service_tier ?? undefined,
    supports_implicit_caching: endpoint.supports_implicit_caching,
    provider_name: endpoint.provider_name ?? undefined,
    tag: endpoint.tag ?? undefined,
  });
}

/** The two documents to merge into our files: the lab with its card, and the provider with its offering. */
export function documentsOf(options: {
  readonly model: OpenRouterModel | unknown;
  readonly endpoint: unknown;
  readonly lab?: string;
  readonly provider?: string;
}): { readonly labs: Plain; readonly providers: Plain; readonly notes: readonly string[] } {
  const model = ModelSchema.parse(options.model);
  const lab = options.lab ?? authorOf(model.id);
  const card = cardOf(model);
  const notes: string[] = [];
  if (missingDimensions(card)) {
    notes.push(
      "this is an embedding model: the standard's card carries no vector dimensions. Add them to its embeddings output modality: " +
        "{ type: embeddings, supported_parameters: { dimensions: { type: enum, values: [...], default: n } } }, " +
        "and `extensions: { embedding: { inputs_per_call: n } }`.",
    );
  }
  const offering = offeringOf(options.endpoint, { id: model.id, labModel: `${lab}/${card["id"]}` });
  return {
    labs: { labs: [{ id: lab, name: labNameOf(model), models: [card] }] },
    providers: { providers: [{ id: options.provider ?? "PROVIDER", models: [offering] }] },
    notes,
  };
}

/** Plain objects as YAML. */
export function yamlOf(value: unknown): string {
  return Bun.YAML.stringify(value, null, 2);
}

// ── fetching (the only part that touches the network) ──────────────────────────

async function getJson(path: string): Promise<unknown> {
  const response = await fetch(`${BASE}${path}`, { headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`${BASE}${path}: HTTP ${response.status}`);
  }
  return response.json();
}

function listOf(raw: unknown): unknown[] {
  const parsed = z.looseObject({ data: z.array(z.unknown()) }).safeParse(raw);
  return parsed.success ? parsed.data.data : [];
}

async function findModel(id: string): Promise<unknown> {
  for (const path of ["/models", "/embeddings/models"]) {
    const found = listOf(await getJson(path)).find((entry) => (entry as { id?: unknown }).id === id);
    if (found !== undefined) {
      return found;
    }
  }
  throw new Error(`${id} is in neither ${BASE}/models nor ${BASE}/embeddings/models`);
}

type Arguments = { readonly id: string; readonly provider?: string; readonly lab?: string; readonly tag?: string };

export function parseArguments(argv: readonly string[]): Arguments {
  const flags = new Map<string, string>();
  const positional: string[] = [];
  for (let at = 0; at < argv.length; at += 1) {
    const item = argv[at] as string;
    if (item.startsWith("--")) {
      const value = argv[at + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${item} needs a value`);
      }
      flags.set(item.slice(2), value);
      at += 1;
    } else {
      positional.push(item);
    }
  }
  const unknown = [...flags.keys()].filter((name) => !["provider", "lab", "tag"].includes(name));
  if (unknown.length > 0 || positional.length !== 1) {
    throw new Error("usage: bun examples/ImportOpenRouter.ts <openrouter model id> [--provider <our provider id>] [--lab <lab id>] [--tag <endpoint tag>]");
  }
  const id = positional[0] as string;
  if (!MODEL_ID.test(id)) {
    throw new Error(`'${id}' is not an OpenRouter model id (author/slug)`);
  }
  return {
    id,
    ...(flags.has("provider") ? { provider: flags.get("provider") as string } : {}),
    ...(flags.has("lab") ? { lab: flags.get("lab") as string } : {}),
    ...(flags.has("tag") ? { tag: flags.get("tag") as string } : {}),
  };
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2));
  const model = await findModel(args.id);
  const endpoints = endpointsOf(await getJson(`/models/${args.id}/endpoints`));
  const endpoint = args.tag === undefined ? endpoints[0] : endpoints.find((one) => one.tag === args.tag);
  if (endpoint === undefined) {
    const tags = endpoints.map((one) => one.tag).join(", ") || "none";
    throw new Error(args.tag === undefined ? `${args.id} has no endpoints` : `${args.id} has no endpoint tagged '${args.tag}' (tags: ${tags})`);
  }
  const documents = documentsOf({ model, endpoint, ...(args.lab === undefined ? {} : { lab: args.lab }), ...(args.provider === undefined ? {} : { provider: args.provider }) });
  console.log("# ── config/model_labs.yaml: merge under `labs:` (add the card to the lab's `models:` when the lab exists) ──");
  console.log(yamlOf(documents.labs));
  console.log("# ── config/model_providers.yaml: add the offering to the `models:` of your provider row ──");
  console.log("# `id` is OpenRouter's; set it to what your provider is called with. The price is OpenRouter's for this endpoint.");
  console.log(yamlOf(documents.providers));
  for (const note of documents.notes) {
    console.error(`note: ${note}`);
  }
}
