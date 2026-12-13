import { ENDPOINT_KINDS } from "../../../../../packages/core/src/operations/Names";
import { perTokenToPerMillion } from "../models/Price";
import { findAspect, findOperation, sharedEndpoints } from "./Catalogue";
import type { CatalogueAspect, OperationCatalogue } from "./Catalogue";

// Pure edits of the `operations` value of a session type (or a session, or an agent): `{ model?, <aspect>: { enabled, executors, prompt, budget, options,
// operations: { <operation>: { same fields } } } }`, in the spelling of the settings (snake_case, as the host stores them). Every function returns a new value
// and leaves out what an edit empties, so a layer holds only what a person set. `validateOperations` is the check before a save; the host's schema
// (`OperationsSettingsSchema`, `agent/src/records/Settings.ts`) is the authority and `tests/app/OperationsSettings.test.ts` holds the two together.

export type Dict = Record<string, unknown>;
/** The place a field is edited: an aspect, or one operation of it. */
export type OperationScope = { readonly aspect: string; readonly operation?: string };
export const OperationField = { Enabled: "enabled", Executors: "executors", Prompt: "prompt", Budget: "budget", Options: "options" } as const;
export type OperationField = (typeof OperationField)[keyof typeof OperationField];
/** One executor of a chain, as stored. */
export type Executor = {
  endpoint: string;
  model?: string;
  provider?: Dict;
  request?: Dict;
  min_confidence?: number;
  shadow?: boolean;
};

const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);
const isBlank = (value: unknown): boolean => value === undefined || value === "" || (Array.isArray(value) && value.length === 0) || (isDict(value) && Object.keys(value).length === 0);

const COMMON_FIELDS: readonly string[] = Object.values(OperationField);
const OVERRIDES = "operations";

/** The group a scope names, as stored (an empty one when nothing is set). */
export function readScope(value: Dict | undefined, scope: OperationScope): Dict {
  const aspect = value?.[scope.aspect];
  if (!isDict(aspect)) {
    return {};
  }
  if (scope.operation === undefined) {
    return aspect;
  }
  const own = isDict(aspect[OVERRIDES]) ? aspect[OVERRIDES][scope.operation] : undefined;
  return isDict(own) ? own : {};
}

/** One field of a scope as stored, or undefined when the layer does not set it. */
export const readField = (value: Dict | undefined, scope: OperationScope, field: OperationField): unknown => readScope(value, scope)[field];

/** The chain of a scope as stored (an empty list when it sets none). */
export const readExecutors = (value: Dict | undefined, scope: OperationScope): Executor[] => {
  const list = readField(value, scope, OperationField.Executors);
  return Array.isArray(list) ? (list as Executor[]) : [];
};

function withScope(value: Dict | undefined, scope: OperationScope, change: (group: Dict) => Dict): Dict {
  const root: Dict = { ...(value ?? {}) };
  let aspect: Dict;
  if (scope.operation === undefined) {
    aspect = change({ ...readScope(value, scope) });
  } else {
    aspect = { ...readScope(value, { aspect: scope.aspect }) };
    const overrides: Dict = isDict(aspect[OVERRIDES]) ? { ...aspect[OVERRIDES] } : {};
    const next = change({ ...readScope(value, scope) });
    if (isBlank(next)) {
      delete overrides[scope.operation];
    } else {
      overrides[scope.operation] = next;
    }
    if (isBlank(overrides)) {
      delete aspect[OVERRIDES];
    } else {
      aspect[OVERRIDES] = overrides;
    }
  }
  if (isBlank(aspect)) {
    delete root[scope.aspect];
  } else {
    root[scope.aspect] = aspect;
  }
  return root;
}

/** Sets one field of a scope; an empty value removes it, so the layer below shows through again. */
export function setField(value: Dict | undefined, scope: OperationScope, field: OperationField, fieldValue: unknown): Dict {
  return withScope(value, scope, (group) => {
    if (isBlank(fieldValue)) {
      delete group[field];
    } else {
      group[field] = fieldValue;
    }
    return group;
  });
}

export const setEnabled = (value: Dict | undefined, scope: OperationScope, enabled: boolean | undefined): Dict => setField(value, scope, OperationField.Enabled, enabled);

/** A prompt: the whole text, or only the guidance given to the model; an empty text removes it. */
export function setPrompt(value: Dict | undefined, scope: OperationScope, prompt: { readonly text?: string; readonly guidance?: string } | undefined): Dict {
  const stored = !isBlank(prompt?.text) ? prompt!.text : !isBlank(prompt?.guidance) ? { guidance: prompt!.guidance } : undefined;
  return setField(value, scope, OperationField.Prompt, stored);
}

export const setBudget = (value: Dict | undefined, scope: OperationScope, maxTokens: number | undefined): Dict =>
  setField(value, scope, OperationField.Budget, maxTokens === undefined ? undefined : { max_tokens: maxTokens });

/** Sets one option of the scope's options (undefined removes it). */
export function setOption(value: Dict | undefined, scope: OperationScope, name: string, optionValue: unknown): Dict {
  const stored = readField(value, scope, OperationField.Options);
  const options: Dict = isDict(stored) ? { ...stored } : {};
  if (optionValue === undefined) {
    delete options[name];
  } else {
    options[name] = optionValue;
  }
  return setField(value, scope, OperationField.Options, options);
}

/** The model every operation that names none runs on. */
export function setDefaultModel(value: Dict | undefined, model: string | undefined): Dict {
  const next: Dict = { ...(value ?? {}) };
  if (isBlank(model)) {
    delete next["model"];
  } else {
    next["model"] = model;
  }
  return next;
}

const writeChain = (value: Dict | undefined, scope: OperationScope, chain: readonly Executor[]): Dict => setField(value, scope, OperationField.Executors, chain);

export const addExecutor = (value: Dict | undefined, scope: OperationScope, executor: Executor): Dict => writeChain(value, scope, [...readExecutors(value, scope), executor]);

export const removeExecutor = (value: Dict | undefined, scope: OperationScope, index: number): Dict =>
  writeChain(value, scope, readExecutors(value, scope).filter((_, at) => at !== index));

export function moveExecutor(value: Dict | undefined, scope: OperationScope, from: number, to: number): Dict {
  const chain = [...readExecutors(value, scope)];
  if (from === to || from < 0 || to < 0 || from >= chain.length || to >= chain.length) {
    return value ?? {};
  }
  const [moved] = chain.splice(from, 1);
  chain.splice(to, 0, moved!);
  return writeChain(value, scope, chain);
}

/** Changes fields of one executor (endpoint, model, provider, request, min_confidence, shadow); an undefined field is removed. */
export function patchExecutor(value: Dict | undefined, scope: OperationScope, index: number, patch: Partial<Record<keyof Executor, unknown>>): Dict {
  const chain = readExecutors(value, scope);
  if (chain[index] === undefined) {
    return value ?? {};
  }
  const next: Dict = { ...chain[index] };
  for (const [name, fieldValue] of Object.entries(patch)) {
    if (fieldValue === undefined) {
      delete next[name];
    } else {
      next[name] = fieldValue;
    }
  }
  return writeChain(value, scope, chain.map((one, at) => (at === index ? (next as Executor) : one)));
}

/** Sets or removes one key of an executor's `request`; `request` is dropped when it becomes empty. */
export function patchExecutorRequest(value: Dict | undefined, scope: OperationScope, index: number, name: string, requestValue: unknown): Dict {
  const stored = readExecutors(value, scope)[index]?.request;
  const request: Dict = isDict(stored) ? { ...stored } : {};
  if (requestValue === undefined || requestValue === "") {
    delete request[name];
  } else {
    request[name] = requestValue;
  }
  return patchExecutor(value, scope, index, { request: isBlank(request) ? undefined : request });
}

/** The json_mode values of a decision executor's request (same as `DECISION_JSON_MODES` in the agent's settings). */
export const DECISION_JSON_MODES: readonly string[] = ["auto", "structured", "plain"];

export type DecisionKind = "native" | "structured" | "plain" | "none";
export type DecisionOffering = { address: string; name?: string | null; decision?: string; pricing?: { prompt?: string; completion?: string } | null };
export type DecisionBadge = Exclude<DecisionKind, "none">;
export type DecisionChoice = { address: string; label: string; badge: DecisionBadge; pricePerMillion: { input: string | null; output: string | null } };

export const DECISION_NONE_NOTE = "Models that produce no text (embeddings, image, audio) cannot answer a decision, so they are not listed.";
const BADGES: readonly string[] = ["native", "structured", "plain"];
const listed = (offering: DecisionOffering): boolean => offering.decision !== undefined && BADGES.includes(offering.decision);
const perMillion = (perToken: string | undefined): string | null => (perToken === undefined ? null : perTokenToPerMillion(perToken));
const asNumber = (text: string | null): number => (text === null ? Number.POSITIVE_INFINITY : Number(text));

/** The models that can answer a decision (native, structured or plain), cheapest first by input then output price per million tokens; unpriced last, ties by address. */
export function decisionChoices(offerings: readonly DecisionOffering[]): DecisionChoice[] {
  return offerings
    .filter(listed)
    .map((one) => ({
      address: one.address,
      label: one.name || one.address,
      badge: one.decision as DecisionBadge,
      pricePerMillion: { input: perMillion(one.pricing?.prompt), output: perMillion(one.pricing?.completion) },
    }))
    .sort((a, b) => {
      const input = asNumber(a.pricePerMillion.input) - asNumber(b.pricePerMillion.input);
      const output = asNumber(a.pricePerMillion.output) - asNumber(b.pricePerMillion.output);
      return (Number.isNaN(input) ? 0 : input) || (Number.isNaN(output) ? 0 : output) || a.address.localeCompare(b.address);
    });
}

/** How many offerings are hidden because they cannot answer a decision (`none` or unknown). */
export const hiddenDecisionCount = (offerings: readonly DecisionOffering[]): number => offerings.filter((one) => !listed(one)).length;

/** "$0.25 in / $1.25 out per 1M tokens", or "price unknown" when either price is missing. */
export const decisionPriceLabel = (choice: DecisionChoice): string =>
  choice.pricePerMillion.input === null || choice.pricePerMillion.output === null
    ? "price unknown"
    : `$${choice.pricePerMillion.input} in / $${choice.pricePerMillion.output} out per 1M tokens`;

export const DECISION_PRESET_LABEL = "Cheap decision model first, chat as fallback";
/** Kept equal to `DECISION_PRESET_CONFIDENCE` and `decisionPresetChain` of `agent/src/operations/DecisionPreset.ts` (a test holds the two together). */
export const DECISION_PRESET_CONFIDENCE = 0.85;
export const decisionPresetChain = (model: string): Executor[] => [
  { endpoint: ENDPOINT_KINDS.Decision, model, min_confidence: DECISION_PRESET_CONFIDENCE, shadow: true },
  { endpoint: ENDPOINT_KINDS.Chat, model: "inherit" },
];

/** Replaces the scope's chain with the preset on `model`. */
export const applyDecisionPreset = (value: Dict | undefined, scope: OperationScope, model: string): Dict => writeChain(value, scope, decisionPresetChain(model));

/** True when the aspect's operations all take a decision executor. */
export const aspectTakesDecision = (aspect: CatalogueAspect): boolean => sharedEndpoints(aspect).includes(ENDPOINT_KINDS.Decision);

const EXECUTOR_FIELDS: readonly string[] = ["endpoint", "model", "provider", "request", "min_confidence", "shadow"];

function checkBudget(budget: unknown, where: string, problems: string[]): void {
  if (!isDict(budget)) {
    problems.push(`${where}.budget: must be an object`);
    return;
  }
  for (const [name, tokens] of Object.entries(budget)) {
    if (name !== "max_tokens") {
      problems.push(`${where}.budget.${name}: unknown setting`);
    } else if (!Number.isInteger(tokens) || (tokens as number) < 1) {
      problems.push(`${where}.budget.max_tokens: must be a whole number of at least 1`);
    }
  }
}

function checkExecutor(executor: unknown, at: string, where: string, allowed: readonly string[], problems: string[]): void {
  if (!isDict(executor)) {
    problems.push(`${at}: must be an object`);
    return;
  }
  for (const key of Object.keys(executor)) {
    if (!EXECUTOR_FIELDS.includes(key)) {
      problems.push(`${at}.${key}: unknown setting`);
    }
  }
  if (typeof executor["endpoint"] !== "string" || !allowed.includes(executor["endpoint"])) {
    problems.push(`${at}.endpoint: ${where} takes endpoints ${allowed.join(", ")}, not ${String(executor["endpoint"])}`);
  }
  if (executor["model"] !== undefined && (typeof executor["model"] !== "string" || executor["model"] === "")) {
    problems.push(`${at}.model: must be a model address or inherit`);
  }
  if (executor["endpoint"] === ENDPOINT_KINDS.Decision && (typeof executor["model"] !== "string" || executor["model"].trim() === "" || executor["model"] === "inherit")) {
    problems.push(`${at}.model: a decision executor needs a model address`);
  }
  const request = executor["request"];
  if (request !== undefined) {
    if (!isDict(request)) {
      problems.push(`${at}.request: must be an object`);
    } else {
      if (request["json_mode"] !== undefined && !DECISION_JSON_MODES.includes(request["json_mode"] as string)) {
        problems.push(`${at}.request.json_mode: must be ${DECISION_JSON_MODES.join(", ")}`);
      }
      if (request["question"] !== undefined && typeof request["question"] !== "string") {
        problems.push(`${at}.request.question: must be a text`);
      }
    }
  }
  const confidence = executor["min_confidence"];
  if (confidence !== undefined && (typeof confidence !== "number" || confidence < 0 || confidence > 1)) {
    problems.push(`${at}.min_confidence: must be between 0 and 1`);
  }
  if (executor["shadow"] !== undefined && typeof executor["shadow"] !== "boolean") {
    problems.push(`${at}.shadow: must be true or false`);
  }
}

function checkGroup(group: unknown, where: string, allowed: readonly string[], problems: string[]): void {
  if (!isDict(group)) {
    problems.push(`${where}: must be an object`);
    return;
  }
  for (const key of Object.keys(group)) {
    if (!COMMON_FIELDS.includes(key) && key !== OVERRIDES) {
      problems.push(`${where}.${key}: unknown setting`);
    }
  }
  if (group["enabled"] !== undefined && typeof group["enabled"] !== "boolean") {
    problems.push(`${where}.enabled: must be true or false`);
  }
  const prompt = group["prompt"];
  if (prompt !== undefined && typeof prompt !== "string" && !(isDict(prompt) && typeof prompt["guidance"] === "string")) {
    problems.push(`${where}.prompt: must be a text or { guidance }`);
  }
  if (group["budget"] !== undefined) {
    checkBudget(group["budget"], where, problems);
  }
  if (group["options"] !== undefined && !isDict(group["options"])) {
    problems.push(`${where}.options: must be an object`);
  }
  const executors = group["executors"];
  if (executors === undefined) {
    return;
  }
  if (!Array.isArray(executors) || executors.length === 0) {
    problems.push(`${where}.executors: must be a list with at least one executor`);
    return;
  }
  executors.forEach((executor: unknown, index) => checkExecutor(executor, `${where}.executors[${index}]`, where, allowed, problems));
}

/** What is wrong with an operations value, in words (empty when it is fine): unknown aspects, operations and settings, endpoints an operation does not allow, bad numbers. */
export function validateOperations(value: unknown, catalogue: OperationCatalogue): string[] {
  if (!isDict(value)) {
    return ["operations: must be an object"];
  }
  const problems: string[] = [];
  for (const [key, group] of Object.entries(value)) {
    if (key === "model") {
      if (typeof group !== "string" || group === "") {
        problems.push("operations.model: must be a model address");
      }
      continue;
    }
    const aspect = findAspect(catalogue, key);
    if (aspect === undefined) {
      problems.push(`operations.${key}: unknown aspect`);
      continue;
    }
    checkGroup(group, key, sharedEndpoints(aspect), problems);
    const overrides = isDict(group) ? group[OVERRIDES] : undefined;
    if (overrides === undefined) {
      continue;
    }
    if (!isDict(overrides)) {
      problems.push(`${key}.operations: must be an object`);
      continue;
    }
    for (const [name, own] of Object.entries(overrides)) {
      const operation = findOperation(catalogue, `${key}.${name}`);
      if (operation === undefined) {
        problems.push(`${key}.operations.${name}: unknown operation`);
      } else {
        checkGroup(own, `${key}.operations.${name}`, operation.endpoints, problems);
      }
    }
  }
  return problems;
}
