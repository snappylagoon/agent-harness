import type { ScriptToolsHostBindings } from "@agent-harness/plugin-sdk";

export type { ScriptToolsHostBindings } from "@agent-harness/plugin-sdk";

export const scriptToolsHostBindingNames = [
  "runScript", "AiOwnTools", "AiToolAccess", "AiToolErrorKind", "AiToolSpecSchema",
  "AiToolUnion", "HostedTool", "aiToolError", "SCRIPT_TOOL_NAMES", "SCRIPT_TOOL_PREFIX",
  "SCRIPT_TOOL_TRUST", "HookEvent", "HookKind", "registerTurnTools",
] as const satisfies readonly (keyof ScriptToolsHostBindings)[];

let bindings: Readonly<ScriptToolsHostBindings> | undefined;
// Live exports retain the original public names and types. Read after configuration.
export let MAX_EXPOSED_NAME: number;
export let SCRIPT_TOOL_GATE_MATCHER: readonly string[];

const fields: Readonly<Record<string, readonly string[]>> = {
  AiToolAccess: ["Read", "Write"],
  AiToolErrorKind: ["Target"],
  SCRIPT_TOOL_NAMES: ["read", "write", "run"],
  SCRIPT_TOOL_TRUST: ["unknown", "trusted", "needsApproval"],
  HookEvent: ["PreToolUse"],
  HookKind: ["Gate"],
};

/** Capture a complete binding set; a rejected replacement leaves the old set intact. */
export function configureScriptToolsBindings(next: Readonly<ScriptToolsHostBindings>): void {
  const captured = Object.fromEntries(scriptToolsHostBindingNames.map((name) => [name, next?.[name]]));
  for (const name of scriptToolsHostBindingNames) {
    const value = captured[name];
    const members = fields[name];
    const valid = members !== undefined
      ? value !== null && typeof value === "object" && members.every((key) => typeof (value as Record<string, unknown>)[key] === "string" && (value as Record<string, string>)[key] !== "")
      : name === "SCRIPT_TOOL_PREFIX" ? typeof value === "string" && value.length > 0 && value.length < 64
      : name === "AiToolSpecSchema" ? value !== null && typeof value === "object" && "parse" in value && typeof value.parse === "function"
      : typeof value === "function";
    if (!valid) throw new TypeError(`script-tools: host binding '${name}' has an invalid shape`);
  }
  const ready = Object.freeze(captured) as unknown as Readonly<ScriptToolsHostBindings>;
  const limit = 64 - ready.SCRIPT_TOOL_PREFIX.length;
  const matcher = [ready.SCRIPT_TOOL_NAMES.write, ready.SCRIPT_TOOL_NAMES.run, `${ready.SCRIPT_TOOL_PREFIX}*`];
  bindings = ready;
  MAX_EXPOSED_NAME = limit;
  SCRIPT_TOOL_GATE_MATCHER = matcher;
}

export function getScriptToolsBindings(): Readonly<ScriptToolsHostBindings> {
  if (bindings === undefined) throw new Error("script-tools: configureScriptToolsBindings must be called by the host before using host helpers");
  return bindings;
}

export function runScript(...args: Parameters<ScriptToolsHostBindings["runScript"]>): ReturnType<ScriptToolsHostBindings["runScript"]> {
  return getScriptToolsBindings().runScript(...args);
}
