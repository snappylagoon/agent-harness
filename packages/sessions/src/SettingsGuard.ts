import { commandNameMatchesAny } from "@agent-harness/core";
import { AI_ROUTING_DEFAULTS, aiGraphRoutingLevel, aiPermissionSettingsNarrowed, aiToolAccessRank } from "@agent-harness/agent";
import type { AspectId } from "@agent-harness/core";
import { ASPECT_IDS, OPERATIONS, operationsOfAspect } from "@agent-harness/core";
import { assignmentSettingsOf, memoryLabelsMode } from "./records/Settings";
import type { MemoryLabelsMode, MemoryVisibility, RecallSources, SessionConfig } from "./records/Settings";


const VISIBILITY_WIDTH: Readonly<Record<MemoryVisibility, number>> = { session: 0, owner: 1, tenant: 2 };
const SOURCES_WIDTH: Readonly<Record<RecallSources, number>> = { session: 0, tenant: 1 };
const LABELS_WIDTH: Readonly<Record<MemoryLabelsMode, number>> = { off: 0, existing: 1, create: 2 };
const LIMITS = ["maxTurns", "maxTotalTokens", "maxCostUsd", "maxOutputTokens", "maxRunningSubagents"] as const;

export function widenings(type: SessionConfig, over: SessionConfig): readonly string[] {
  type = assignmentSettingsOf(type);
  over = assignmentSettingsOf(over);
  const keys: string[] = [];
  const typeAgent = type.agent ?? {};
  const overAgent = over.agent ?? {};

  if (overAgent.permissions !== undefined && typeof aiPermissionSettingsNarrowed(typeAgent.permissions ?? {}, overAgent.permissions) === "string") {
    keys.push("agent.permissions");
  }
  const ask = overAgent.approvals?.autoApprove;
  if (ask !== undefined && ask !== null) {
    const held = typeAgent.approvals?.autoApprove;
    if (held === undefined || held === null || aiToolAccessRank(ask) > aiToolAccessRank(held)) {
      keys.push("agent.approvals.autoApprove");
    }
  }
  const enabled = overAgent.tools?.enabled;
  const heldTools = typeAgent.tools?.enabled;
  if (enabled !== undefined && heldTools !== undefined && enabled.some((name) => !heldTools.includes(name))) {
    keys.push("agent.tools.enabled");
  }
  const access = overAgent.tools?.access;
  const heldAccess = typeAgent.tools?.access;
  if (access !== undefined && heldAccess !== undefined && aiToolAccessRank(access) > aiToolAccessRank(heldAccess)) {
    keys.push("agent.tools.access");
  }
  const mode = overAgent.routing?.mode;
  if (mode !== undefined && aiGraphRoutingLevel(mode) > aiGraphRoutingLevel(typeAgent.routing?.mode ?? AI_ROUTING_DEFAULTS.mode)) {
    keys.push("agent.routing.mode");
  }
  for (const name of LIMITS) {
    const asked = over.limits?.[name];
    const held = type.limits?.[name];
    if (asked !== undefined && held !== undefined && asked > held) {
      keys.push(`limits.${name}`);
    }
  }
  keys.push(...operationWidenings(type, over));
  keys.push(...commandWidenings(type, over));
  return keys;
}

type Budgeted = { readonly budget?: { readonly max_tokens?: number } } | undefined;

function overrideBudget(config: SessionConfig, aspect: AspectId, name: string): number | undefined {
  return (config.operations?.[aspect]?.operations as Readonly<Record<string, Budgeted>> | undefined)?.[name]?.budget?.max_tokens;
}

function operationWidenings(type: SessionConfig, over: SessionConfig): readonly string[] {
  const keys: string[] = [];
  const visibility = over.operations?.memory?.options?.visibility;
  if (visibility !== undefined && VISIBILITY_WIDTH[visibility] > VISIBILITY_WIDTH[type.operations?.memory?.options?.visibility ?? "session"]) {
    keys.push("operations.memory.options.visibility");
  }
  if (over.operations?.memory?.options?.labels?.mode !== undefined && LABELS_WIDTH[memoryLabelsMode(over)] > LABELS_WIDTH[memoryLabelsMode(type)]) {
    keys.push("operations.memory.options.labels.mode");
  }
  const sources = over.operations?.memory?.operations?.recall?.options?.sources;
  const heldSources = type.operations?.memory?.operations?.recall?.options?.sources ?? "session";
  if (sources !== undefined && SOURCES_WIDTH[sources] > SOURCES_WIDTH[heldSources]) {
    keys.push("operations.memory.operations.recall.options.sources");
  }
  for (const aspect of ASPECT_IDS) {
    const asked = over.operations?.[aspect]?.budget?.max_tokens;
    const held = type.operations?.[aspect]?.budget?.max_tokens;
    if (asked !== undefined && held !== undefined && asked > held) {
      keys.push(`operations.${aspect}.budget.max_tokens`);
    }
    for (const id of operationsOfAspect(aspect)) {
      const name = OPERATIONS[id].operation;
      const own = overrideBudget(over, aspect, name);
      const heldOwn = overrideBudget(type, aspect, name);
      if (own !== undefined && heldOwn !== undefined && own > heldOwn) {
        keys.push(`operations.${aspect}.operations.${name}.budget.max_tokens`);
      }
    }
  }
  return keys;
}

function listWidenings(
  prefix: "commands" | "userPrompts",
  held: { readonly enabled?: readonly string[]; readonly disabled?: readonly string[]; readonly workspace?: boolean },
  asked: { readonly enabled?: readonly string[]; readonly disabled?: readonly string[]; readonly workspace?: boolean },
): readonly string[] {
  const keys: string[] = [];
  const typeOff = held.disabled ?? [];
  const enabled = asked.enabled;
  if (enabled !== undefined && enabled.some((name) => commandNameMatchesAny(typeOff, name) || (held.enabled !== undefined && !commandNameMatchesAny(held.enabled, name)))) {
    keys.push(`${prefix}.enabled`);
  }
  const disabled = asked.disabled;
  if (disabled !== undefined && typeOff.some((name) => !commandNameMatchesAny(disabled, name))) {
    keys.push(`${prefix}.disabled`);
  }
  if (asked.workspace === true && held.workspace !== true) {
    keys.push(`${prefix}.workspace`);
  }
  return keys;
}

function commandWidenings(type: SessionConfig, over: SessionConfig): readonly string[] {
  return [
    ...listWidenings("commands", type.commands ?? {}, over.commands ?? {}),
    ...listWidenings("userPrompts", type.userPrompts ?? {}, over.userPrompts ?? {}),
  ];
}

const AGENT_BUDGET = ["maxSteps", "maxTotalTokens", "maxSeconds", "maxCostUsd", "maxOperationTokens"] as const;

export function agentLayerWidenings(type: SessionConfig, layer: SessionConfig): readonly string[] {
  const keys = [...widenings(type, { agent: layer.agent ?? {} })];
  for (const name of AGENT_BUDGET) {
    const asked = layer.agent?.budget?.[name];
    const held = type.agent?.budget?.[name];
    if (typeof asked === "number" && typeof held === "number" && asked > held) {
      keys.push(`agent.budget.${name}`);
    }
  }
  return keys;
}
