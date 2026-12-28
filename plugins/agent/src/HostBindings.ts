import type { AgentHostBindings } from "@agent-harness/plugin-sdk";

// Original import names: constructors and values retain the host's identities.
export const agentHostBindingNames = [
  "AiAgent", "AiAgentConfigSchema", "operationSettings", "ScreenedRuntime",
  "defaultGraph", "KEEP_RECENT_BATCHES", "KEEP_RECENT_TURNS", "OVER_RATIO",
  "Compact", "GENERATE", "AGENT_LIST", "AGENT_START", "APPLY_CHECKPOINTS",
  "SKILLS_TOOL", "AiToolUnion", "registryClient", "resolveModel", "AiToolSchema",
  "AiToolAccess", "AiToolErrorKind", "AiToolSpecSchema", "aiToolCompleted",
  "aiToolFailed", "aiToolFailedWith", "aiToolListLists", "approvalFor", "ToolCallFailed",
  "createToolInputValidator",
] as const satisfies readonly (keyof AgentHostBindings)[];
// Make additions to the SDK contract an explicit integration decision.
type MissingBinding = Exclude<keyof AgentHostBindings, typeof agentHostBindingNames[number]>;
const complete: [MissingBinding] extends [never] ? true : never = true;
void complete;

let bindings: Readonly<AgentHostBindings> | undefined;

/** Validate a captured snapshot atomically; rejected replacement keeps the old one. */
export function configureAgentBindings(next: Readonly<AgentHostBindings>): void {
  const captured = Object.fromEntries(agentHostBindingNames.map((name) => [name, next?.[name]]));
  for (const name of agentHostBindingNames) {
    const value = captured[name];
    const valid = name === "AiAgentConfigSchema" || name === "AiToolSchema" || name === "AiToolSpecSchema"
      ? value !== null && typeof value === "object" && "parse" in value && typeof value.parse === "function"
      : name === "KEEP_RECENT_BATCHES" || name === "KEEP_RECENT_TURNS" || name === "OVER_RATIO" ? typeof value === "number" && Number.isFinite(value)
      : name === "GENERATE" ? hasStrings(value, ["name"])
      : name === "AGENT_LIST" || name === "AGENT_START" || name === "SKILLS_TOOL" ? typeof value === "string"
      : name === "APPLY_CHECKPOINTS" ? hasStrings(value, ["OnThreshold"])
      : name === "AiToolAccess" ? hasStrings(value, ["Read", "Write"])
      : name === "AiToolErrorKind" ? hasStrings(value, ["Denied", "Target", "Input"])
      : typeof value === "function";
    if (!valid) throw new TypeError(`agent: host binding '${name}' has an invalid shape`);
  }
  bindings = Object.freeze(captured) as unknown as Readonly<AgentHostBindings>;
}

function hasStrings(value: unknown, keys: readonly string[]): boolean {
  return value !== null && typeof value === "object" && keys.every((key) =>
    key in value && typeof (value as Record<string, unknown>)[key] === "string");
}

export function getAgentBindings(): Readonly<AgentHostBindings> {
  if (bindings === undefined) throw new Error("agent: configureAgentBindings must be called by the host before using host helpers");
  return bindings;
}
