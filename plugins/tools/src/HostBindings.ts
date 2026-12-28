import type { ToolsHostBindings, PluginServiceBindings } from "@agent-harness/plugin-sdk";

/** Only the consumed structural contract; the host supplies the original scrubber. */
export interface PatternScrub {
  readonly text: string;
  readonly found: Readonly<Partial<Record<string, number>>>;
}

/** Non-SDK implementations remain owned by providers, secrets and seams. */
export interface ToolBindings extends ToolsHostBindings, Pick<PluginServiceBindings, "registryClient" | "liveAccess" | "liveFiles" | "liveEmbedding" | "liveTenant"> {
  scrubPatterns(text: string): PatternScrub;
}

export const toolHostBindingNames = ["localRuntime", "assignmentRuntime", "tool", "aiToolListOf", "aiToolListEverything", "AiToolInvocationSchema", "MemoryScopeSchema", "MemoryAccessSpecSchema", "BuiltinTool", "DEFAULT_BUILTIN_TOOLS", "FOLDER_TOOLS", "WORKSPACES_ENV", "ShellKind", "builtinTools", "fileTools", "searchTools", "issueTools", "timerTools", "worktreeTools", "assignmentTalkTools", "turnUnitOf", "reviewRequiredFor", "chooseShell", "describeShell", "isShellKind", "sessionReach", "sessionWorkspaces", "toolCallContext", "inFullFolder", "bashUnasked", "terminalRunUnasked", "terminalSendUnasked"] as const satisfies readonly (keyof ToolsHostBindings)[];
const names = [...toolHostBindingNames, "registryClient", "scrubPatterns", "liveAccess", "liveFiles", "liveEmbedding", "liveTenant"] as const satisfies readonly (keyof ToolBindings)[];
let bindings: Readonly<ToolBindings> | undefined;

/** Atomic configuration: invalid replacements leave the previous bindings intact. */
export function configureToolBindings(next: Readonly<ToolBindings>): void {
  const captured = Object.fromEntries(names.map((name) => [name, next?.[name]]));
  for (const name of names) {
    const value = captured[name];
    const valid = name === "AiToolInvocationSchema" || name === "MemoryScopeSchema" || name === "MemoryAccessSpecSchema"
      ? value !== null && typeof value === "object" && "parse" in value && typeof value.parse === "function"
      : name === "DEFAULT_BUILTIN_TOOLS" || name === "FOLDER_TOOLS" ? Array.isArray(value)
      : name === "WORKSPACES_ENV" ? typeof value === "string"
      : name === "BuiltinTool" || name === "ShellKind" ? value !== null && typeof value === "object"
      : typeof value === "function";
    if (!valid) throw new TypeError(`tools: host binding '${name}' has an invalid shape`);
  }
  bindings = Object.freeze(captured) as unknown as Readonly<ToolBindings>;
}

export function getToolBindings(): Readonly<ToolBindings> {
  if (bindings === undefined) throw new Error("tools: configureToolBindings must be called by the host before using host helpers");
  return bindings;
}

export function registryClient(...args: Parameters<ToolBindings["registryClient"]>): ReturnType<ToolBindings["registryClient"]> {
  return getToolBindings().registryClient(...args);
}
export function scrubPatterns(...args: Parameters<ToolBindings["scrubPatterns"]>): PatternScrub {
  return getToolBindings().scrubPatterns(...args);
}
export function liveAccess(...args: Parameters<ToolBindings["liveAccess"]>): ReturnType<ToolBindings["liveAccess"]> {
  return getToolBindings().liveAccess(...args);
}
export function liveFiles(...args: Parameters<ToolBindings["liveFiles"]>): ReturnType<ToolBindings["liveFiles"]> {
  return getToolBindings().liveFiles(...args);
}
export function liveEmbedding(...args: Parameters<ToolBindings["liveEmbedding"]>): ReturnType<ToolBindings["liveEmbedding"]> {
  return getToolBindings().liveEmbedding(...args);
}
export function liveTenant(...args: Parameters<ToolBindings["liveTenant"]>): ReturnType<ToolBindings["liveTenant"]> {
  return getToolBindings().liveTenant(...args);
}
