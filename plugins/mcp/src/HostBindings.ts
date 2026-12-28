import type { McpHostBindings } from "@agent-harness/plugin-sdk";

export const mcpHostBindingNames = [
  "McpErrorCode", "MCP_LOADING", "REDACTED", "scrubMcpEnvValue", "scrubMcpHeaders",
  "scrubText", "scrubUrl", "AiToolAccess", "AiToolErrorKind", "AiToolFailure",
  "LocalRuntime", "McpRuntime", "TOOL_NAME_SEPARATOR", "aiToolListEverything",
  "mcpHttp", "mcpStdio", "runtimeToolEntry", "registerRuntime",
] as const satisfies readonly (keyof McpHostBindings)[];

let configured: Readonly<McpHostBindings> | undefined;
// A live public export: after configuration this is the original host object.
export type McpErrorCode = McpHostBindings["McpErrorCode"][keyof McpHostBindings["McpErrorCode"]];
export let McpErrorCode: McpHostBindings["McpErrorCode"];

/** Configure the same module instance used to mount Servers, before mounting. */
export function configureMcpBindings(next: Readonly<McpHostBindings>): void {
  const captured = Object.fromEntries(mcpHostBindingNames.map((name) => [name, next?.[name]]));
  for (const name of mcpHostBindingNames) {
    const value = captured[name];
    const valid = name === "REDACTED" || name === "TOOL_NAME_SEPARATOR"
      ? typeof value === "string"
      : name === "McpErrorCode" || name === "MCP_LOADING" || name === "AiToolAccess" || name === "AiToolErrorKind"
        ? value !== null && typeof value === "object"
        : typeof value === "function";
    if (!valid) throw new TypeError(`mcp: host binding '${name}' has an invalid shape`);
  }
  configured = Object.freeze(captured) as unknown as Readonly<McpHostBindings>;
  McpErrorCode = configured.McpErrorCode;
}

/** No fallback transports, policies, constructors or scrubbers. */
export function mcpBindings(): Readonly<McpHostBindings> {
  if (configured === undefined) throw new Error("mcp: configureMcpBindings must be called by the host before using host helpers");
  return configured;
}
