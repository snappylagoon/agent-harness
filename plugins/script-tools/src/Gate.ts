import { HookDecisionKind } from "@agent-harness/plugin-sdk";
import type { ScriptToolTrust } from "@agent-harness/plugin-sdk";
import { getScriptToolsBindings } from "./HostBindings";


export { SCRIPT_TOOL_GATE_MATCHER } from "./HostBindings";

const SCRIPT_TOOL_ASK_OPS: readonly string[] = ["create", "update"];

export function scriptSummary(given: Record<string, unknown>): string {
  const manifest = typeof given["manifest"] === "object" && given["manifest"] !== null ? (given["manifest"] as Record<string, unknown>) : {};
  const description = typeof manifest["description"] === "string" ? manifest["description"] : typeof given["description"] === "string" ? given["description"] : "";
  const source = typeof given["source"] === "string" ? given["source"] : typeof given["script"] === "string" ? given["script"] : "";
  const head = source.trim().split(/\r?\n/).slice(0, 3).join(" / ").slice(0, 200);
  return [description === "" ? "" : `description: ${description}`, head === "" ? "" : `source starts: ${head}`].filter((part) => part !== "").join("; ");
}

export function scriptToolDecision(input: { readonly toolName: string; readonly toolInput: unknown; readonly trust?: ScriptToolTrust }): { readonly decision: typeof HookDecisionKind.Ask; readonly reason: string } | null {
  const { SCRIPT_TOOL_NAMES, SCRIPT_TOOL_PREFIX, SCRIPT_TOOL_TRUST } = getScriptToolsBindings();
  const given = typeof input.toolInput === "object" && input.toolInput !== null && !Array.isArray(input.toolInput) ? (input.toolInput as Record<string, unknown>) : {};
  const text = (value: unknown): string => (typeof value === "string" && value !== "" ? value : "unknown");
  if (input.toolName === SCRIPT_TOOL_NAMES.write) {
    if (typeof given["op"] !== "string" || !SCRIPT_TOOL_ASK_OPS.includes(given["op"])) {
      return null;
    }
    const summary = scriptSummary(given);
    return { decision: HookDecisionKind.Ask, reason: `${given["op"]} the script tool "${text(given["name"])}" (scope ${text(given["scope"])}): the script runs with the rights of the user${summary === "" ? "" : ` (${summary})`}: a person decides` };
  }
  const name = input.toolName === SCRIPT_TOOL_NAMES.run ? text(given["name"]) : input.toolName.startsWith(SCRIPT_TOOL_PREFIX) ? input.toolName.slice(SCRIPT_TOOL_PREFIX.length) : null;
  if (name !== null && input.trust === SCRIPT_TOOL_TRUST.needsApproval) {
    return { decision: HookDecisionKind.Ask, reason: `the script tool "${name}" is new to this workspace or changed since it was last approved, and it runs with the rights of the user: a person decides` };
  }
  return null;
}
