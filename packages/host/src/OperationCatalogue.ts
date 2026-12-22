
import { DEFAULT_EXECUTORS } from "@agent-harness/agent";
import { jsonCopy } from "@agent-harness/core";
import {
  ASPECTS,
  ASPECT_IDS,
  ENDPOINT_KIND_LIST,
  IMPLEMENTED_ENDPOINTS,
  OPERATIONS,
  OPERATION_IDS,
  type AspectId,
  type OperationId,
  type AiPrompt,
} from "@agent-harness/core";
import {
  CATALOG_SELECT_PROMPT,
  CLASSIFY_PROMPT,
  DECIDE_PROMPT,
  FACT_EXTRACTION_PROMPT,
  MEMORY_RECALL_PROMPT,
  MEMORY_RESOLVE_PROMPT,
  PERMISSION_CHECK_PROMPT,
  SUMMARIZE_PROMPT,
  TITLE_PROMPT,
  TURN_SUMMARY_PROMPT,
  COMMIT_SUMMARY_PROMPT,
  jsonSchemaOf,
} from "@agent-harness/core/operations/index";

export type OperationCatalogueEntry = {
  readonly id: OperationId;
  readonly aspect: AspectId;
  readonly operation: string;
  readonly promptId: string;
  readonly endpoints: readonly string[];
  readonly implementedEndpoints: readonly string[];
  readonly defaultExecutors: readonly Record<string, unknown>[];
  readonly enabledByDefault: boolean;
  readonly inheritsAspectOptions: boolean;
  readonly defaultSettings: Readonly<Record<string, unknown>>;
  readonly optionsSchema: Record<string, unknown>;
  readonly optionDefaults: Readonly<Record<string, unknown>>;
  readonly promptParameters: readonly { readonly name: string; readonly required: boolean }[];
};

export type OperationCatalogueAspect = {
  readonly id: AspectId;
  readonly title: string;
  readonly description: string;
  readonly optionsSchema: Record<string, unknown>;
  readonly operations: readonly OperationCatalogueEntry[];
};

export type OperationCatalogue = {
  readonly endpointKinds: readonly string[];
  readonly aspects: readonly OperationCatalogueAspect[];
};

const ASPECT_TEXT: Readonly<Record<AspectId, { readonly title: string; readonly description: string }>> = {
  title: { title: "Title", description: "Names the session from what it is about." },
  memory: { title: "Memory", description: "Extracts, resolves and recalls the facts worth keeping across sessions." },
  decisions: { title: "Decisions", description: "Answers the yes or no questions and the choices among labels the agent asks of a side model." },
  permission: { title: "Permission", description: "Decides whether a tool call that would ask a person may run." },
  summaries: { title: "Summaries", description: "The model, prompt and budget that summarise the conversation: the session summary a compaction keeps, and optionally a summary of each turn for search." },
  compaction: { title: "Compaction", description: "Decides when and how earlier history is trimmed or summarized. The summarizer's model, prompt and budget are set on Summaries." },
  catalogue: { title: "Catalogue", description: "Chooses which skills and tools of a large catalogue to load for a request." },
};

const DEFAULT_PROMPTS: Readonly<Record<OperationId, AiPrompt>> = {
  [OPERATIONS["title.generate"].id]: TITLE_PROMPT,
  [OPERATIONS["memory.extract"].id]: FACT_EXTRACTION_PROMPT,
  [OPERATIONS["memory.recall"].id]: MEMORY_RECALL_PROMPT,
  [OPERATIONS["memory.resolve"].id]: MEMORY_RESOLVE_PROMPT,
  [OPERATIONS["decisions.decide"].id]: DECIDE_PROMPT,
  [OPERATIONS["decisions.classify"].id]: CLASSIFY_PROMPT,
  [OPERATIONS["permission.check"].id]: PERMISSION_CHECK_PROMPT,
  [OPERATIONS["summaries.session"].id]: SUMMARIZE_PROMPT,
  [OPERATIONS["compaction.context"].id]: SUMMARIZE_PROMPT,
  [OPERATIONS["summaries.turn"].id]: TURN_SUMMARY_PROMPT,
  [OPERATIONS["summaries.commit"].id]: COMMIT_SUMMARY_PROMPT,
  [OPERATIONS["catalogue.select"].id]: CATALOG_SELECT_PROMPT,
};

const plain = (value: unknown): Record<string, unknown> => jsonCopy(value) as Record<string, unknown>;

function entryOf(id: OperationId): OperationCatalogueEntry {
  const spec = OPERATIONS[id];
  return {
    id,
    aspect: spec.aspect,
    operation: spec.operation,
    promptId: spec.promptId,
    endpoints: [...spec.endpoints],
    implementedEndpoints: spec.endpoints.filter((kind) => IMPLEMENTED_ENDPOINTS.includes(kind)),
    defaultExecutors: DEFAULT_EXECUTORS.map(plain),
    enabledByDefault: spec.enabled,
    inheritsAspectOptions: spec.inherits,
    defaultSettings: plain(spec.defaults),
    optionsSchema: jsonSchemaOf(spec.optionsSchema),
    optionDefaults: plain(spec.optionDefaults),
    promptParameters: DEFAULT_PROMPTS[id].parameters.map((parameter) => ({ name: parameter.name, required: parameter.required })),
  };
}

export function operationCatalogue(): OperationCatalogue {
  return {
    endpointKinds: [...ENDPOINT_KIND_LIST],
    aspects: ASPECT_IDS.map((id) => ({
      id,
      ...ASPECT_TEXT[id],
      optionsSchema: jsonSchemaOf(ASPECTS[id].options),
      operations: OPERATION_IDS.filter((operation) => OPERATIONS[operation].aspect === id).map(entryOf),
    })),
  };
}
