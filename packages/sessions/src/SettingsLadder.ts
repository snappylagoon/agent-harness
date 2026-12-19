import { AiAgentConfigSchema, aiAgentConfigOverriddenBy, type AiAgentConfig, operationSettings } from "@agent-harness/agent";
import { DEFAULT_FILE_MAX_BYTES } from "./files/FileStore";
import type { SessionAgent } from "./records/SessionAgent";
import { agentLayerWidenings } from "./SettingsGuard";
import { DEFAULT_DELEGATION_REVIEW, type DelegationReviewMode, OPERATIONS, SKILL_TURN_TOOLS, diffDocuments } from "@agent-harness/core";
import { DEFAULT_MEMORY_KINDS, SessionConfigSchema, sessionConfigOverriddenBy } from "./records/Settings";
import type {
  MemoryVisibility,
  RecallSources,
  SessionConfig,
  SessionFilesSettings,
  SessionRuntime,
  SessionSettings,
  SessionTypeSettings,
} from "./records/Settings";

/**
 * The settings ladder: the agent's own, then the session type's layer, then the session's own layer, then what a call asks for.
 *
 * The type's and the session's layers are stored, sparse `SessionConfig`s (one shape: `SettingsLayer`); a session runs with the type's with its own laid over it (`effectiveSessionConfig`). The loop merges the call's own
 * settings over it field by field (the loop's own merge), so there is nothing here to keep in step with `AiAgentConfig`:
 *
 *     agent.request(..., { settings: effective.agent });   // the loop merges it over the agent's own, and enforces
 *                                                          // that a request narrows its limits and never widens them
 *
 * Only `effective.agent` goes to the loop. The session flow reads the rest of `effective` (history, summary, feedback,
 * graph) itself.
 */

/** A config that sets nothing. */
export const EMPTY_CONFIG: SessionConfig = SessionConfigSchema.parse({});

/** The type's layer as the settings a session runs with: what it sets, and nothing where it sets nothing. */
export function effectiveConfig(typeSettings: SessionTypeSettings | null | undefined): SessionConfig {
  return typeSettings?.config ?? EMPTY_CONFIG;
}

/**
 * How a session runs: its type's runtime, with the session's own harness (`SessionConfig.harness`) laid over the type's
 * `runtime.harness`. The session graph is the type's alone. A type with no runtime has no graph to carry the harness: the
 * turn reads `config.harness` then (`SessionAgentSource.agentFor`). Harness precedence: session > type runtime > agent
 * definition > `internal`.
 */
export function effectiveRuntime(
  typeSettings: SessionTypeSettings | null | undefined,
  sessionLayer?: { readonly config: SessionConfig } | null,
): SessionRuntime | null {
  const runtime = typeSettings?.runtime ?? null;
  const harness = sessionLayer?.config.harness;
  return runtime !== null && harness !== undefined ? { ...runtime, harness } : runtime;
}

/**
 * `config` with memory off: no fact kept after the turn (`operations.memory.enabled`) and nothing recalled into it
 * (`operations.memory.operations.recall.enabled`). What a turn whose spec remembers nothing (`AgentSpec.remembers`) runs
 * with: its graph, its journal and its recall all read `operations.memory`.
 */
export function withoutMemory(config: SessionConfig): SessionConfig {
  const memory = config.operations?.memory ?? {};
  const off = { ...memory, enabled: false, operations: { ...memory.operations, recall: { ...memory.operations?.recall, enabled: false } } };
  return { ...config, operations: { ...config.operations, memory: off } };
}

/** The kinds the type closes the list to (`operations.memory.options.kinds`), or null: the registry's categories are the kinds. */
export function memoryKindList(config: SessionConfig): readonly string[] | null {
  const kinds = config.operations?.memory?.options?.kinds;
  return kinds !== undefined && kinds.length > 0 ? kinds : null;
}

/** The kinds a fact of this session may have: its `memory.options.kinds`, or the operations' own four when it names none. */
export function memoryKinds(config: SessionConfig): readonly string[] {
  return memoryKindList(config) ?? DEFAULT_MEMORY_KINDS;
}

/**
 * Who finds this type's facts in a search across sessions: its `memory.options.visibility`, or `session` (nobody) when it
 * names none. Give it the type's layer: a session cannot share its facts wider than its type does.
 */
export function memoryVisibility(config: SessionConfig): MemoryVisibility {
  return operationSettings(config.operations, OPERATIONS["memory.extract"].id).options.visibility ?? "session";
}

/** `memory.recall` with every value read: what a turn recalls, and how (A10). `enabled` false: nothing. */
export type RecallPolicy = {
  readonly enabled: boolean;
  readonly judge: boolean;
  readonly sources: RecallSources;
  readonly candidates: number;
  /** `null`: the floor of the embedding model (`recallFloorOf`). */
  readonly minRelevance: number | null;
  readonly maxItems: number;
  readonly maxTokens: number;
};

const RECALL = OPERATIONS["memory.recall"];

/** What a session recalls when no layer says: the table's values (recall is off unless a layer switches it on). */
export const RECALL_DEFAULTS: RecallPolicy = {
  enabled: RECALL.enabled,
  judge: RECALL.optionDefaults.judge ?? true,
  sources: RECALL.optionDefaults.sources ?? "session",
  candidates: RECALL.optionDefaults.candidates ?? 20,
  minRelevance: null,
  maxItems: RECALL.optionDefaults.max_items ?? 8,
  maxTokens: RECALL.optionDefaults.max_tokens ?? 1500,
};

/** What a session recalls, from its effective `operations.memory.operations.recall`: each value, or its default. */
export function memoryRecall(config: SessionConfig): RecallPolicy {
  const recall = operationSettings(config.operations, OPERATIONS["memory.recall"].id);
  const o = recall.options;
  const d = RECALL_DEFAULTS;
  return {
    enabled: recall.enabled,
    judge: o.judge ?? d.judge,
    sources: o.sources ?? d.sources,
    candidates: o.candidates || d.candidates,
    minRelevance: o.min_relevance ?? d.minRelevance,
    maxItems: o.max_items || d.maxItems,
    maxTokens: o.max_tokens || d.maxTokens,
  };
}

/**
 * `memory.resolve` with every value read: how the embedder links a new fact to the same fact's cluster in its sharing
 * boundary (deduplication.md, layer 2). `enabled` false: every fact is a cluster of its own. The thresholds and why they are
 * what they are are in the table (`core/src/operations/Names.ts`).
 */
export type ResolvePolicy = {
  readonly enabled: boolean;
  readonly sameAbove: number;
  readonly askAbove: number;
  readonly candidates: number;
};

const RESOLVE = OPERATIONS["memory.resolve"];

export const RESOLVE_DEFAULTS: ResolvePolicy = {
  enabled: RESOLVE.enabled,
  sameAbove: RESOLVE.optionDefaults.same_above ?? 0.96,
  askAbove: RESOLVE.optionDefaults.ask_above ?? 0.5,
  candidates: RESOLVE.optionDefaults.candidates ?? 5,
};

/** How a type's facts are resolved: each value, or its default. An `ask_above` over `same_above` is read as `same_above` (nothing asks the judge). */
export function memoryResolve(config: SessionConfig): ResolvePolicy {
  const resolve = operationSettings(config.operations, OPERATIONS["memory.resolve"].id);
  const o = resolve.options;
  const d = RESOLVE_DEFAULTS;
  const same = o.same_above ?? d.sameAbove;
  return {
    enabled: resolve.enabled,
    sameAbove: same,
    askAbove: Math.min(o.ask_above ?? d.askAbove, same),
    candidates: o.candidates || d.candidates,
  };
}

/** What a call asks for when nothing says (the described models' and the card's default). */
export const DEFAULT_OUTPUT_TOKENS = 8_192;

/**
 * `settings` asking no more output tokens per call than `ceiling` (`limits.maxOutputTokens`): a value past it runs at the
 * ceiling, never refused. `own`: these are the agent's own settings, whose unset value is the default per call, so a
 * ceiling below the default is set as theirs.
 */
export function cappedOutput(
  settings: AiAgentConfig,
  ceiling: number | null | undefined,
  options: { readonly own?: boolean } = {},
): AiAgentConfig {
  if (ceiling === null || ceiling === undefined) {
    return settings;
  }
  let asked: number | undefined = settings.generation?.text?.maxOutputTokens;
  if (asked === undefined && options.own === true) {
    asked = DEFAULT_OUTPUT_TOKENS;
  }
  if (asked === undefined || asked <= ceiling) {
    return settings;
  }
  return aiAgentConfigOverriddenBy(
    settings,
    AiAgentConfigSchema.parse({ generation: { text: { maxOutputTokens: ceiling } } }),
  );
}

/** What a session may attach when no layer says less. `allowedTypes` null: every media type. */
export type FilesPolicy = {
  readonly maxBytes: number;
  readonly maxPerSession: number;
  readonly allowedTypes: readonly string[] | null;
  /** Whether attached documents are extracted and searched. A layer can only turn it off. */
  readonly ingest: boolean;
};

export const FILES_DEFAULTS: FilesPolicy = { maxBytes: DEFAULT_FILE_MAX_BYTES, maxPerSession: 20, allowedTypes: null, ingest: true };

/** Whether `pattern` (a media type, or a prefix such as `image/*`) covers `type` (itself a media type or a prefix). */
export function mediaTypeCovers(pattern: string, type: string): boolean {
  const have = type.toLowerCase();
  const want = pattern.toLowerCase();
  return want === have || (want.endsWith("/*") && have.startsWith(want.slice(0, -1)));
}

/** Whether a file of `mediaType` may be attached under `policy` (parameters such as `; charset=utf-8` are ignored). */
export function filesAllow(policy: FilesPolicy, mediaType: string): boolean {
  const bare = mediaType.split(";")[0]?.trim() ?? "";
  return policy.allowedTypes === null || policy.allowedTypes.some((pattern) => mediaTypeCovers(pattern, bare));
}

/** The types both lists allow: an entry of one that the other covers (null: every type). */
function narrowedTypes(base: readonly string[] | null, over: readonly string[] | undefined): readonly string[] | null {
  if (over === undefined) {
    return base;
  }
  if (base === null) {
    return over;
  }
  const kept = [...over.filter((type) => base.some((pattern) => mediaTypeCovers(pattern, type))), ...base.filter((type) => over.some((pattern) => mediaTypeCovers(pattern, type)))];
  return [...new Set(kept)];
}

/** `policy` narrowed by one layer: a number is the smaller of the two, a list keeps what both allow, and a layer never widens. */
export function narrowedFiles(policy: FilesPolicy, layer: SessionFilesSettings | null | undefined): FilesPolicy {
  return {
    maxBytes: Math.min(policy.maxBytes, layer?.maxBytes ?? policy.maxBytes),
    maxPerSession: Math.min(policy.maxPerSession, layer?.maxPerSession ?? policy.maxPerSession),
    allowedTypes: narrowedTypes(policy.allowedTypes, layer?.allowedTypes),
    ingest: policy.ingest && (layer?.ingest ?? true),
  };
}

/**
 * What a session may attach: the code default, narrowed by the session type's layer, then by what one call asks for. A layer
 * that asks for more than the one below it gets the one below (a tenant cannot raise what the code allows).
 */
export function filesPolicy(config: SessionConfig, call?: SessionFilesSettings | null): FilesPolicy {
  return narrowedFiles(narrowedFiles(FILES_DEFAULTS, config.files), call);
}

// ── the session's own layer ──────────────────────────────────────────────────────────────────────────────────────────

/** The type's layer with the session's own over it: what it sets wins, field by field, and what it leaves out inherits. */
export function effectiveSessionConfig(
  typeSettings: SessionTypeSettings | null | undefined,
  sessionSettings: SessionSettings | null | undefined,
  agentLayer?: SessionConfig | null,
): SessionConfig {
  const typeOwn = effectiveConfig(typeSettings);
  // code default < type < agent < session < request: the agent layer is laid over the type, and only narrows it
  const type =
    agentLayer === undefined || agentLayer === null || Object.keys(agentLayer).length === 0
      ? typeOwn
      : sessionConfigOverriddenBy(typeOwn, narrowedAgentLayer(typeOwn, agentLayer));
  const own = sessionSettings?.config;
  if (own === undefined || Object.keys(own).length === 0) {
    return type;
  }
  const merged = sessionConfigOverriddenBy(type, own);
  if (own.files === undefined) {
    return merged;
  }
  // files only narrow: a session cannot attach more than its type allows
  const policy = narrowedFiles(narrowedFiles(FILES_DEFAULTS, type.files), own.files);
  return { ...merged, files: { ...policy, allowedTypes: policy.allowedTypes ?? undefined } };
}

/**
 * An agent that lists its tools by name and has a skill that brings turn tools (`SKILL_TURN_TOOLS`: the browser skill brings `browser_*`) is
 * enabled for them too: loading the skill is enough to call them. An agent with no `skills` key has every skill.
 */
function withSkillTurnTools(enabled: readonly string[], skills: readonly unknown[] | undefined): string[] {
  const named = skills === undefined ? null : new Set(skills.map((entry) => (typeof entry === "string" ? entry : (entry as { name?: string }).name)));
  const brought = Object.entries(SKILL_TURN_TOOLS).filter(([skill]) => named === null || named.has(skill)).flatMap(([, tools]) => tools);
  return [...new Set([...enabled, ...brought])];
}

/**
 * The agent layer of a binding: the sparse settings its definition sets (model, reasoning, loop budget, auto-approve level and
 * enabled tools), read from the snapshot taken at bind. Null while nothing is bound or the agent sets none of them.
 */
export function agentLayerOf(binding: SessionAgent | null | undefined): SessionConfig | null {
  const definition = binding?.definitionSnapshot.definition;
  if (definition === undefined) {
    return null;
  }
  const text = {
    ...(definition.model === undefined ? {} : { model: definition.model }),
    ...(definition.reasoning === undefined ? {} : { reasoning: definition.reasoning }),
  };
  const denyCommands = definition.deny_commands === undefined || definition.deny_commands.length === 0 ? undefined : [...definition.deny_commands];
  const permissionsSet = { ...(denyCommands === undefined ? {} : { denyCommands }), ...(definition.shell_profile === undefined ? {} : { shellProfile: definition.shell_profile }) };
  const permissions = Object.keys(permissionsSet).length === 0 ? undefined : permissionsSet;
  const toolsSet = {
    ...(definition.tools?.enabled === undefined ? {} : { enabled: withSkillTurnTools(definition.tools.enabled, definition.skills) }),
    ...(definition.tools?.access === undefined ? {} : { access: definition.tools.access }),
  };
  const agent = {
    ...(Object.keys(text).length === 0 ? {} : { generation: { text } }),
    ...(definition.limits === undefined || Object.keys(definition.limits).length === 0 ? {} : { budget: { ...definition.limits } }),
    ...(definition.approvals?.autoApprove === undefined ? {} : { approvals: { autoApprove: definition.approvals.autoApprove } }),
    ...(Object.keys(toolsSet).length === 0 ? {} : { tools: toolsSet }),
    ...(permissions === undefined ? {} : { permissions }),
    ...(definition.browser_profile === undefined ? {} : { browser: { profile: definition.browser_profile } }),
    ...(definition.computer_profile === undefined ? {} : { computer: { profile: definition.computer_profile } }),
  };
  return Object.keys(agent).length === 0 ? null : SessionConfigSchema.parse({ agent });
}

/** The agent layer without the keys wider than the type: a type that narrowed after the bind wins, an agent never widens. */
export function narrowedAgentLayer(type: SessionConfig, layer: SessionConfig): SessionConfig {
  return withoutKeys(layer, agentLayerWidenings(type, layer));
}

/**
 * `config` with the keys at `paths` (dotted, camelCase as the schema spells them) left out, so they inherit again; a group
 * emptied by it is left out too. A path that is not set is ignored.
 */
export function withoutKeys(config: SessionConfig, paths: readonly string[]): SessionConfig {
  if (paths.length === 0) {
    return config;
  }
  const copy = structuredClone(config) as Record<string, unknown>;
  for (const path of paths) {
    const names = path.split(".");
    const chain: Record<string, unknown>[] = [copy];
    for (const name of names.slice(0, -1)) {
      const next = chain[chain.length - 1]?.[name];
      if (next === null || typeof next !== "object" || Array.isArray(next)) {
        chain.length = 0;
        break;
      }
      chain.push(next as Record<string, unknown>);
    }
    const last = names[names.length - 1];
    if (chain.length === 0 || last === undefined) {
      continue;
    }
    delete chain[chain.length - 1]?.[last];
    for (let depth = chain.length - 1; depth > 0; depth -= 1) {
      if (Object.keys(chain[depth] ?? {}).length === 0) {
        delete chain[depth - 1]?.[names[depth - 1] as string];
      }
    }
  }
  return SessionConfigSchema.parse(copy);
}

// ── diff ───────────────────────────────────────────────────────────────────────

/** The common diff shape of version history (`diffDocuments`): `identical`, `changes[{path, op, before, after}]`, `text[]`. */
export type ConfigDiff = ReturnType<typeof diffDocuments>;

/** The leaves of a plain object under their dotted paths (arrays and other values are leaves; an empty object holds nothing). */
function flattenLeaves(value: unknown, prefix: string, into: Record<string, unknown>): void {
  if (typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)) {
    for (const [key, inner] of Object.entries(value)) {
      flattenLeaves(inner, prefix === "" ? key : `${prefix}.${key}`, into);
    }
    return;
  }
  if (prefix !== "" && value !== undefined) {
    into[prefix] = value;
  }
}

/**
 * What turns layer `a` into layer `b`: both flattened to dotted keys (`agent.budget.maxSteps`), then compared by
 * `diffDocuments`, so a change's `path` is the JSON pointer of that one flat key (`/agent.budget.maxSteps`). A session
 * type's `runtime` is compared too, as `runtime.graph` and `runtime.harness`: pass it as `runtimes`. A null layer sets nothing.
 */
export function diffConfigs(
  a: SessionConfig | null,
  b: SessionConfig | null,
  runtimes?: { readonly from: SessionRuntime | null; readonly to: SessionRuntime | null },
): ConfigDiff {
  const flat = (config: SessionConfig | null, runtime: SessionRuntime | null | undefined): Record<string, unknown> => {
    const into: Record<string, unknown> = {};
    flattenLeaves(config ?? {}, "", into);
    if (runtime !== null && runtime !== undefined) {
      flattenLeaves({ runtime }, "", into);
    }
    return into;
  };
  return diffDocuments(flat(a, runtimes?.from), flat(b, runtimes?.to));
}

/** `delegation.review` of a settings config: who reviews a finished task. Unset: `off` (the task waits in `in_review` for a person). */
export function delegationReviewOf(config: SessionConfig): DelegationReviewMode {
  return config.delegation?.review ?? DEFAULT_DELEGATION_REVIEW;
}
