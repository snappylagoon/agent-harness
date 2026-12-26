import { AiAgentConfigSchema, aiAgentConfigOverriddenBy, type AiAgentConfig, operationSettings } from "@agent-harness/agent";
import { DEFAULT_FILE_MAX_BYTES } from "./files/FileStore";
import type { SessionAgent } from "./records/SessionAgent";
import { agentLayerWidenings } from "./SettingsGuard";
import { DEFAULT_DELEGATION_REVIEW, type DelegationReviewMode, OPERATIONS, SKILL_TURN_TOOLS, diffDocuments } from "@agent-harness/core";
import { DEFAULT_MEMORY_KINDS, SessionConfigSchema, assignmentSettingsOf, sessionConfigOverriddenBy } from "./records/Settings";
import type {
  MemoryVisibility,
  RecallSources,
  SessionConfig,
  SessionFilesSettings,
  SessionRuntime,
  SessionSettings,
  SessionTypeSettings,
} from "./records/Settings";


export const EMPTY_CONFIG: SessionConfig = SessionConfigSchema.parse({});

export function effectiveConfig(typeSettings: SessionTypeSettings | null | undefined): SessionConfig {
  return typeSettings?.config === undefined ? EMPTY_CONFIG : assignmentSettingsOf(typeSettings.config);
}

export function effectiveRuntime(
  typeSettings: SessionTypeSettings | null | undefined,
  sessionLayer?: { readonly config: SessionConfig } | null,
): SessionRuntime | null {
  const runtime = typeSettings?.runtime ?? null;
  const harness = sessionLayer?.config.harness;
  return runtime !== null && harness !== undefined ? { ...runtime, harness } : runtime;
}

export function withoutMemory(config: SessionConfig): SessionConfig {
  const memory = config.operations?.memory ?? {};
  const off = { ...memory, enabled: false, operations: { ...memory.operations, recall: { ...memory.operations?.recall, enabled: false } } };
  return { ...config, operations: { ...config.operations, memory: off } };
}

export function memoryKindList(config: SessionConfig): readonly string[] | null {
  const kinds = config.operations?.memory?.options?.kinds;
  return kinds !== undefined && kinds.length > 0 ? kinds : null;
}

export function memoryKinds(config: SessionConfig): readonly string[] {
  return memoryKindList(config) ?? DEFAULT_MEMORY_KINDS;
}

export function memoryVisibility(config: SessionConfig): MemoryVisibility {
  return operationSettings(config.operations, OPERATIONS["memory.extract"].id).options.visibility ?? "session";
}

export type RecallPolicy = {
  readonly enabled: boolean;
  readonly judge: boolean;
  readonly sources: RecallSources;
  readonly candidates: number;
  readonly minRelevance: number | null;
  readonly maxItems: number;
  readonly maxTokens: number;
};

const RECALL = OPERATIONS["memory.recall"];

export const RECALL_DEFAULTS: RecallPolicy = {
  enabled: RECALL.enabled,
  judge: RECALL.optionDefaults.judge ?? true,
  sources: RECALL.optionDefaults.sources ?? "session",
  candidates: RECALL.optionDefaults.candidates ?? 20,
  minRelevance: null,
  maxItems: RECALL.optionDefaults.max_items ?? 8,
  maxTokens: RECALL.optionDefaults.max_tokens ?? 1500,
};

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

export const DEFAULT_OUTPUT_TOKENS = 32_768;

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

export type FilesPolicy = {
  readonly maxBytes: number;
  readonly maxPerSession: number;
  readonly allowedTypes: readonly string[] | null;
  readonly ingest: boolean;
};

export const FILES_DEFAULTS: FilesPolicy = { maxBytes: DEFAULT_FILE_MAX_BYTES, maxPerSession: 20, allowedTypes: null, ingest: true };

export function mediaTypeCovers(pattern: string, type: string): boolean {
  const have = type.toLowerCase();
  const want = pattern.toLowerCase();
  return want === have || (want.endsWith("/*") && have.startsWith(want.slice(0, -1)));
}

export function filesAllow(policy: FilesPolicy, mediaType: string): boolean {
  const bare = mediaType.split(";")[0]?.trim() ?? "";
  return policy.allowedTypes === null || policy.allowedTypes.some((pattern) => mediaTypeCovers(pattern, bare));
}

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

export function narrowedFiles(policy: FilesPolicy, layer: SessionFilesSettings | null | undefined): FilesPolicy {
  return {
    maxBytes: Math.min(policy.maxBytes, layer?.maxBytes ?? policy.maxBytes),
    maxPerSession: Math.min(policy.maxPerSession, layer?.maxPerSession ?? policy.maxPerSession),
    allowedTypes: narrowedTypes(policy.allowedTypes, layer?.allowedTypes),
    ingest: policy.ingest && (layer?.ingest ?? true),
  };
}

export function filesPolicy(config: SessionConfig, call?: SessionFilesSettings | null): FilesPolicy {
  return narrowedFiles(narrowedFiles(FILES_DEFAULTS, config.files), call);
}


export function effectiveSessionConfig(
  typeSettings: SessionTypeSettings | null | undefined,
  sessionSettings: SessionSettings | null | undefined,
  agentLayer?: SessionConfig | null,
): SessionConfig {
  const typeOwn = effectiveConfig(typeSettings);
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
  const policy = narrowedFiles(narrowedFiles(FILES_DEFAULTS, type.files), own.files);
  return { ...merged, files: { ...policy, allowedTypes: policy.allowedTypes ?? undefined } };
}

function withSkillTurnTools(enabled: readonly string[], skills: readonly unknown[] | undefined): string[] {
  const named = skills === undefined ? null : new Set(skills.map((entry) => (typeof entry === "string" ? entry : (entry as { name?: string }).name)));
  const brought = Object.entries(SKILL_TURN_TOOLS).filter(([skill]) => named === null || named.has(skill)).flatMap(([, tools]) => tools);
  return [...new Set([...enabled, ...brought])];
}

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

export function narrowedAgentLayer(type: SessionConfig, layer: SessionConfig): SessionConfig {
  return withoutKeys(layer, agentLayerWidenings(type, layer));
}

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


export type ConfigDiff = ReturnType<typeof diffDocuments>;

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

export function assignmentReviewOf(config: SessionConfig): DelegationReviewMode {
  return config.assignment?.review ?? config.delegation?.review ?? DEFAULT_DELEGATION_REVIEW;
}

export { assignmentReviewOf as delegationReviewOf };
