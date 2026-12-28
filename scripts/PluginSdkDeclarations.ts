/** The single Cordis runtime the host owns; the SDK stays a peer of it. */
export const CORDIS = "@deepseek-ai/cordis";

export const SDK_DECLARATION_FILE = "index.d.ts";

const HEADER = "// Generated from @agent-harness/plugin-sdk; read only, do not edit.\n";

/**
 * The self-contained public declarations of the plugin SDK.
 *
 * The SDK entry re-exports the kernel authoring surface, the hook and
 * assignment authoring helpers, a few `core`/`agent` leaf helpers and the clock
 * seam, but the internal packages (`@agent-harness/kernel`, `@agent-harness/core`,
 * `@agent-harness/agent`, `@agent-harness/protocol`) are private and never
 * published. A consumer that links the released bundle cannot resolve those
 * specifiers, so the declarations inline their public shapes instead of
 * re-exporting them. `Service` and `Context` stay re-exports of the one Cordis
 * runtime the host owns (the package declares Cordis as a peer).
 */
export function sdkDeclarations(): string {
  return `${HEADER}import type { Context } from "${CORDIS}";

export { Service, Context } from "${CORDIS}";

export interface IClockService {
  now(): Date;
  sleep(seconds: number): Promise<void>;
  readonly timeZone?: string;
}

declare module "${CORDIS}" {
  interface Context {
    readonly tools: {
      list(): readonly { readonly id: string; readonly entry: IToolEntry }[];
      register(id: string, entry: IToolEntry, ctx: Context): void;
    };
  }
}

type ServiceKey = (keyof Context & string) | "hooks" | "assignableAgents";

interface IPluginDataDeclaration {
  readonly collections: readonly string[];
  readonly files?: boolean | { readonly maxBytes?: number };
  readonly vectors?: boolean;
}

interface IPluginDefinition<TOptions> {
  readonly name: string;
  readonly inject?: readonly ServiceKey[];
  readonly data?: IPluginDataDeclaration;
  readonly capabilities?: readonly string[];
  apply(ctx: Context, options: TOptions): void | Promise<void>;
}

export interface IPlugin<TOptions> {
  readonly name: string;
  readonly inject?: ServiceKey[];
  readonly data?: IPluginDataDeclaration;
  readonly capabilities?: readonly string[];
  apply(ctx: Context, options: TOptions): void | Promise<void>;
}

export declare function definePlugin<TOptions = Record<string, never>>(
  definition: IPluginDefinition<TOptions>,
): IPlugin<TOptions>;

export declare const PluginCapability: {
  readonly ContributeTools: "contribute_tools";
  readonly ContributeSkills: "contribute_skills";
  readonly ContributeAgents: "contribute_agents";
  readonly ContributeCommands: "contribute_commands";
  readonly ContributeUi: "contribute_ui";
  readonly ContributePrompts: "contribute_prompts";
  readonly HooksObserve: "hooks_observe";
  readonly HooksGate: "hooks_gate";
  readonly TurnTools: "turn_tools";
  readonly AssignmentOptions: "assignment_options";
  readonly DelegateOptions: "delegate_options";
  readonly Data: "data";
  readonly Files: "files";
  readonly Vectors: "vectors";
  readonly EventsPublish: "events_publish";
  readonly EventsSubscribe: "events_subscribe";
  readonly Native: "native";
  readonly Network: "network";
  readonly Fs: "fs";
  readonly Secrets: "secrets";
  readonly BrowserAutomation: "browser_automation";
  readonly ComputerAutomation: "computer_automation";
  readonly Dictation: "dictation";
  readonly InvokeModels: "invoke_models";
  readonly SpawnSubagents: "spawn_subagents";
  readonly SpawnDelegates: "spawn_delegates";
  readonly McpServers: "mcp_servers";
  readonly ReplacePrompt: "replace_prompt";
  readonly ReplaceSeam: "replace_seam";
};

interface IEntry {
  readonly version?: string;
  readonly description?: string;
}

export interface IToolCall {
  readonly signal: AbortSignal;
  readonly extras?: Readonly<Record<string, unknown>>;
}

export interface IToolEntry extends IEntry {
  readonly access?: "read" | "write";
  readonly approval?: "call";
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly workspace?: (where: { readonly conversationId: string | null }) => string;
  readonly folders?: (where?: { readonly conversationId: string | null }) => readonly { readonly path: string; readonly access: "ask" | "full" }[];
  readonly shell?: string;
  readonly unasked?: (input: Readonly<Record<string, unknown>>, session?: { readonly allow: readonly string[]; readonly conversationId: string | null }) => boolean;
  handler(input: Record<string, unknown>, call: IToolCall): unknown;
}

export interface IHookIssueView {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status: string;
  readonly body?: string;
}

export interface IHookIssueFilter {
  readonly status?: string;
  readonly limit?: number;
}

export interface IHookSessionView {
  readonly id: string;
  readonly title?: string;
  readonly projectId?: string;
}

export interface IHookProjectView {
  readonly id: string;
  readonly name?: string;
}

export interface IHookLookups {
  getIssue(number: number): Promise<IHookIssueView | null>;
  listIssues(filter?: IHookIssueFilter): Promise<readonly IHookIssueView[]>;
  getSession(): Promise<IHookSessionView | null>;
  getProject(): Promise<IHookProjectView | null>;
}

interface IHookEntry {
  readonly event: string;
  readonly kind: "observe" | "gate";
  readonly matcher?: string | readonly string[] | null;
  readonly handler: (payload: Record<string, unknown>, call: { hookId: string; event: string; signal: AbortSignal; lookups: IHookLookups }) => unknown;
  readonly timeoutMs?: number;
  readonly failure?: "closed" | "open";
}

export interface IPluginHookSpec extends IHookEntry {
  readonly id: string;
}

export declare function registerHook(ctx: Context, spec: IPluginHookSpec): () => void;

export interface IAssignmentOfferScope {
  readonly sessionId: string;
  readonly projectId: string | null;
  readonly agentId: string;
  readonly leadId: string | null;
}

export interface IAssignmentOptions {
  readonly issue?: "optional" | "required";
  readonly taskFolder?: "optional";
}

interface IAssignableAgentsEntry {
  readonly agents?: readonly string[] | "*";
  readonly options: (scope: IAssignmentOfferScope, signal: AbortSignal) => IAssignmentOptions | undefined | Promise<IAssignmentOptions | undefined>;
}

export interface IPluginAssignableAgentsSpec extends IAssignableAgentsEntry {
  readonly id: string;
}

export declare function registerAssignmentOptions(ctx: Context, spec: IPluginAssignableAgentsSpec): () => void;

export declare function assertNever(value: never, what?: string): never;

export declare function yamlText(value: unknown): string;

export declare const ISSUE_WRITE: "issue_write";

export declare const IssueState: {
  readonly Open: "open";
  readonly InProgress: "in_progress";
  readonly InReview: "in_review";
  readonly Closed: "closed";
};
export type IssueState = (typeof IssueState)[keyof typeof IssueState];

export declare function holdsSecrets(relativePath: string): boolean;

export declare const SEARCH_SKIPPED: ReadonlySet<string>;

export declare const HookDecisionKind: {
  readonly Allow: "allow";
  readonly Block: "block";
  readonly Ask: "ask";
  readonly Defer: "defer";
};
export type HookDecisionKind = (typeof HookDecisionKind)[keyof typeof HookDecisionKind];

interface IClock {
  now(): Date;
  sleep(seconds: number): Promise<void>;
  readonly timeZone?: string;
}

export declare class SystemClock implements IClock {
  now(): Date;
  sleep(seconds: number): Promise<void>;
}

export declare class ManualClock implements IClock {
  readonly sleeps: number[];
  readonly timeZone: string;
  constructor(start?: Date, timeZone?: string);
  now(): Date;
  advance(seconds: number): void;
  sleep(seconds: number): Promise<void>;
}
`;
}

/** The module specifiers the declarations reference (for the self-containment guard). */
export function declarationSpecifiers(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/from\s+["']([^"']+)["']/g)) found.push(match[1]!);
  return found;
}
