// Wave 6 contracts erase at runtime. The host supplies these exact imported
// values; authoring a plugin never constructs an engine or sibling service.
import type { Context, IModelEntry, IProviderEntry, ISkillEntry, IToolEntry } from "@agent-harness/kernel";
import type { AiClient, AiProvider, IAiBinding } from "@agent-harness/core";
import type { ExternalSkillOrigin } from "@agent-harness/core/SkillOrigin";
import type { AiSkill } from "@agent-harness/agent";
import type { AiToolError, AiToolSpec, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";

// Structural sibling seams: no engine-to-plugin imports or implementation types.
export interface IBindingProviderEntry extends IProviderEntry<IAiBinding> {
  readonly provider: AiProvider;
  factory(): IAiBinding;
}
export interface IResolvedModel {
  readonly id: string;
  readonly model: IModelEntry;
  readonly providerId: string;
  readonly provider: IBindingProviderEntry;
  binding(): IAiBinding;
}
export interface ISkillFolderEntry extends ISkillEntry {
  readonly skill: AiSkill;
  readonly directory: string;
  readonly origin?: ExternalSkillOrigin;
}
export type { AiGraph } from "@agent-harness/agent";
export type { AiAgentEvent } from "@agent-harness/agent";
export type { IPromptSource } from "@agent-harness/agent";
export type { AiTurnNotes } from "@agent-harness/agent";
export type { IAiRedactor } from "@agent-harness/agent";
export type { AiAgentConfigInput } from "@agent-harness/agent/Authoring";
export type { AiEventSink } from "@agent-harness/agent/Authoring";
export type { AiTokenCounter } from "@agent-harness/core/Authoring";
export type { ApplyCheckpoints } from "@agent-harness/core";
export type { McpLoading } from "@agent-harness/core";
export type { AiApprover } from "@agent-harness/agent/Authoring";
export type { AiServeTools, IAiServedTools, ServeOptions } from "@agent-harness/agent/Authoring";
export type { VersionSource } from "@agent-harness/core";
export type { IAiMcpTransport } from "@agent-harness/agent";
export type { RunRequest } from "@agent-harness/script-runner";
export type { RunResult } from "@agent-harness/script-runner";
export type { ScriptToolTrust } from "@agent-harness/agent";
export type { ScriptToolListing } from "@agent-harness/agent";
export type { TurnToolRow } from "@agent-harness/kernel";
export type { TurnToolsQuery } from "@agent-harness/kernel";
export type { TurnToolsResult } from "@agent-harness/kernel";

/** Host values imported by plugin-agent; reuse existing SDK values for the rest. */
export interface AgentHostBindings {
  readonly AiAgent: typeof import("@agent-harness/agent").AiAgent;
  readonly AiAgentConfigSchema: typeof import("@agent-harness/agent").AiAgentConfigSchema;
  readonly operationSettings: typeof import("@agent-harness/agent").operationSettings;
  readonly ScreenedRuntime: typeof import("@agent-harness/agent").ScreenedRuntime;
  readonly defaultGraph: typeof import("@agent-harness/agent/Authoring").defaultGraph;
  readonly KEEP_RECENT_BATCHES: typeof import("@agent-harness/agent/Authoring").KEEP_RECENT_BATCHES;
  readonly KEEP_RECENT_TURNS: typeof import("@agent-harness/agent/Authoring").KEEP_RECENT_TURNS;
  readonly OVER_RATIO: typeof import("@agent-harness/agent/Authoring").OVER_RATIO;
  readonly Compact: typeof import("@agent-harness/agent/Authoring").Compact;
  readonly GENERATE: typeof import("@agent-harness/agent/Authoring").GENERATE;
  readonly AGENT_LIST: typeof import("@agent-harness/core").AGENT_LIST;
  readonly AGENT_START: typeof import("@agent-harness/core").AGENT_START;
  readonly APPLY_CHECKPOINTS: typeof import("@agent-harness/core").APPLY_CHECKPOINTS;
  readonly SKILLS_TOOL: typeof import("@agent-harness/agent/tools/BuiltinNames").SKILLS_TOOL;
  readonly AiToolUnion: typeof import("@agent-harness/agent").AiToolUnion;
  readonly AiToolSchema: typeof import("@agent-harness/core/Authoring").AiToolSchema;
  readonly AiToolAccess: typeof import("@agent-harness/agent/tools/Contract").AiToolAccess;
  readonly AiToolErrorKind: typeof import("@agent-harness/agent/tools/Contract").AiToolErrorKind;
  readonly AiToolSpecSchema: typeof import("@agent-harness/agent/tools/Contract").AiToolSpecSchema;
  readonly aiToolCompleted: typeof import("@agent-harness/agent/tools/Contract").aiToolCompleted;
  readonly aiToolFailed: typeof import("@agent-harness/agent/tools/Contract").aiToolFailed;
  readonly aiToolFailedWith: typeof import("@agent-harness/agent/tools/Contract").aiToolFailedWith;
  readonly aiToolListLists: typeof import("@agent-harness/agent/tools/Contract").aiToolListLists;
  readonly approvalFor: typeof import("@agent-harness/agent/tools/Contract").approvalFor;
  readonly registryClient: (ctx: Context) => AiClient;
  readonly resolveModel: (ctx: Context, id: string) => IResolvedModel;
  readonly ToolCallFailed: new (error: AiToolError) => Error & { readonly error: AiToolError };
  readonly createToolInputValidator: () => (schema: object) => (input: unknown) => string | undefined;
}

/** Host values imported by plugin-mcp; reuse existing SDK values for the rest. */
export interface McpHostBindings {
  readonly MCP_LOADING: typeof import("@agent-harness/core").MCP_LOADING;
  readonly REDACTED: typeof import("@agent-harness/core").REDACTED;
  readonly scrubMcpEnvValue: typeof import("@agent-harness/core").scrubMcpEnvValue;
  readonly scrubMcpHeaders: typeof import("@agent-harness/core").scrubMcpHeaders;
  readonly scrubText: typeof import("@agent-harness/core").scrubText;
  readonly scrubUrl: typeof import("@agent-harness/core").scrubUrl;
  readonly AiToolAccess: typeof import("@agent-harness/agent").AiToolAccess;
  readonly AiToolErrorKind: typeof import("@agent-harness/agent").AiToolErrorKind;
  readonly AiToolFailure: typeof import("@agent-harness/agent").AiToolFailure;
  readonly LocalRuntime: typeof import("@agent-harness/agent").LocalRuntime;
  readonly McpErrorCode: typeof import("@agent-harness/core").McpErrorCode;
  readonly McpRuntime: typeof import("@agent-harness/agent").McpRuntime;
  readonly TOOL_NAME_SEPARATOR: typeof import("@agent-harness/agent").TOOL_NAME_SEPARATOR;
  readonly aiToolListEverything: typeof import("@agent-harness/agent").aiToolListEverything;
  readonly mcpHttp: typeof import("@agent-harness/agent").mcpHttp;
  readonly mcpStdio: typeof import("@agent-harness/agent").mcpStdio;
  readonly registerRuntime: (ctx: Context, runtime: IAiToolRuntime, prefix?: string, extra?: (tool: string) => Partial<IToolEntry>) => Promise<string[]>;
  readonly runtimeToolEntry: (runtime: IAiToolRuntime, spec: AiToolSpec, extra?: Partial<IToolEntry>) => IToolEntry;
}

/** Host values imported by plugin-script-tools; reuse existing SDK values for the rest. */
export interface ScriptToolsHostBindings {
  readonly runScript: typeof import("@agent-harness/script-runner").run;
  readonly AiOwnTools: typeof import("@agent-harness/agent").AiOwnTools;
  readonly AiToolAccess: typeof import("@agent-harness/agent").AiToolAccess;
  readonly AiToolErrorKind: typeof import("@agent-harness/agent").AiToolErrorKind;
  readonly AiToolSpecSchema: typeof import("@agent-harness/agent").AiToolSpecSchema;
  readonly AiToolUnion: typeof import("@agent-harness/agent").AiToolUnion;
  readonly HostedTool: typeof import("@agent-harness/agent").HostedTool;
  readonly aiToolError: typeof import("@agent-harness/agent").aiToolError;
  readonly SCRIPT_TOOL_PREFIX: typeof import("@agent-harness/core").SCRIPT_TOOL_PREFIX;
  readonly SCRIPT_TOOL_TRUST: typeof import("@agent-harness/agent").SCRIPT_TOOL_TRUST;
  readonly SCRIPT_TOOL_NAMES: typeof import("@agent-harness/core").SCRIPT_TOOL_NAMES;
  readonly HookEvent: typeof import("@agent-harness/agent").HookEvent;
  readonly HookKind: typeof import("@agent-harness/agent").HookKind;
  readonly registerTurnTools: typeof import("@agent-harness/kernel").registerTurnTools;
}

// Imported classes also serve as instance annotations in authored libraries.
export type { AiAgent, ScreenedRuntime, AiToolUnion, AiOwnTools, HostedTool, McpRuntime, LocalRuntime, AiToolFailure } from "@agent-harness/agent";
export type { Compact } from "@agent-harness/agent/Authoring";

/** Structural router lookup replaces the library's side-effect-only plugin import. */
export interface IRoutedHarness {
  readonly id: string;
  readonly entry: import("@agent-harness/kernel").IHarnessEntry<import("@agent-harness/agent").IAiHarness>;
  readonly capabilities: import("@agent-harness/agent").AiHarnessCapabilities;
}
export interface HarnessRouter {
  ids(): string[];
  route(id: string): IRoutedHarness;
  harnessFor(id: string, options?: Readonly<Record<string, unknown>>): Promise<import("@agent-harness/agent").IAiHarness | null>;
  legacyRegistry(): import("@agent-harness/agent").AiHarnessRegistry;
}
export type { AiAgentOptions } from "@agent-harness/agent/Authoring";
export type { HookEventName, HookKind } from "@agent-harness/agent";
