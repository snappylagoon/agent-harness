import { commandNameMatchesAny } from "@agent-harness/core";
import { AI_ROUTING_DEFAULTS, aiGraphRoutingLevel, aiPermissionSettingsNarrowed, aiToolAccessRank } from "@agent-harness/agent";
import type { AspectId } from "@agent-harness/core";
import { ASPECT_IDS, OPERATIONS, operationsOfAspect } from "@agent-harness/core";
import { memoryLabelsMode } from "./records/Settings";
import type { MemoryLabelsMode, MemoryVisibility, RecallSources, SessionConfig } from "./records/Settings";

/**
 * What a session's own layer may not do without the operator's right: widen what its type allows.
 *
 * A type narrows what the agent does (permissions, approvals, the tools it may call, what a session may spend, how widely
 * its facts are shared), and the loop already refuses a call that widens the agent's own settings. A session layer sits
 * between the two, so without this a person who may rename a session could undo the type's narrowing. `widenings` names the
 * keys of `over` that are MORE permissive than `type` says (an absent key in `type` is the agent's own, read as the
 * strictest: nothing auto-approved, manual mode, no wider sharing). The operations (`operations.*`) are guarded for what they
 * share (memory visibility, recall sources, the label mode) and what they may spend (an operation's `budget.max_tokens`).
 * Everything else (the agent's budget, the model and its knobs, titles, the other options, executors and prompts, wait,
 * summaries, queue, `delegation.review`: who reviews a finished task, off or the reviewer) is the session's to set freely; `files` only ever
 * narrows (`effectiveSessionConfig`), so a larger value there reads as the type's.
 */

const VISIBILITY_WIDTH: Readonly<Record<MemoryVisibility, number>> = { session: 0, owner: 1, tenant: 2 };
const SOURCES_WIDTH: Readonly<Record<RecallSources, number>> = { session: 0, tenant: 1 };
const LABELS_WIDTH: Readonly<Record<MemoryLabelsMode, number>> = { off: 0, existing: 1, create: 2 };
const LIMITS = ["maxTurns", "maxTotalTokens", "maxCostUsd", "maxOutputTokens", "maxRunningDelegates"] as const;

export function widenings(type: SessionConfig, over: SessionConfig): readonly string[] {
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

/** The `budget.max_tokens` of the per-operation override `operations.<aspect>.operations.<name>`, when set. */
function overrideBudget(config: SessionConfig, aspect: AspectId, name: string): number | undefined {
  return (config.operations?.[aspect]?.operations as Readonly<Record<string, Budgeted>> | undefined)?.[name]?.budget?.max_tokens;
}

/**
 * The operations settings a session widens: the memory visibility, the label mode and the recall sources above its type's (an
 * absent key in the type is the strictest: `session`, `create` for labels as today, `session`), and a `budget.max_tokens` above the
 * type's (an absent one is not held to a number, like `limits`). Paths are those of the config, aspect or override.
 */
function operationWidenings(type: SessionConfig, over: SessionConfig): readonly string[] {
  const keys: string[] = [];
  const visibility = over.operations?.memory?.options?.visibility;
  if (visibility !== undefined && VISIBILITY_WIDTH[visibility] > VISIBILITY_WIDTH[type.operations?.memory?.options?.visibility ?? "session"]) {
    keys.push("operations.memory.options.visibility");
  }
  // letting the model label more than its type does (`off`, then `existing`, then `create`) is wider than its type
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

/**
 * The commands settings a session widens: a name its type turned off (listed in `enabled`, or dropped from `disabled`), a name its
 * type's `enabled` does not cover, and the working folder's commands when the type did not allow them. Patterns are compared as text
 * (`git:*` covers `git:push` and itself).
 */
function commandWidenings(type: SessionConfig, over: SessionConfig): readonly string[] {
  const keys: string[] = [];
  const held = type.commands ?? {};
  const asked = over.commands ?? {};
  const typeOff = held.disabled ?? [];
  const enabled = asked.enabled;
  if (enabled !== undefined && enabled.some((name) => commandNameMatchesAny(typeOff, name) || (held.enabled !== undefined && !commandNameMatchesAny(held.enabled, name)))) {
    keys.push("commands.enabled");
  }
  const disabled = asked.disabled;
  if (disabled !== undefined && typeOff.some((name) => !commandNameMatchesAny(disabled, name))) {
    keys.push("commands.disabled");
  }
  if (asked.workspace === true && held.workspace !== true) {
    keys.push("commands.workspace");
  }
  return keys;
}

const AGENT_BUDGET = ["maxSteps", "maxTotalTokens", "maxSeconds", "maxCostUsd", "maxOperationTokens"] as const;

/**
 * The keys of an agent's layer (`agentLayerOf`) that are wider than `type`, as paths of the layer: what `widenings` says of the
 * tools, approvals and limits, and the loop budget's numbers above the type's. An agent can only narrow (docs/AGENTS.md): bind
 * refuses these for everyone, an operator too, and a turn leaves them out.
 */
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
