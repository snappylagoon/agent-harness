
export interface IEntry {
  readonly version?: string;
  readonly description?: string;
}

export interface IModelEntry extends IEntry {
  readonly provider?: string;
  readonly address?: string;
  readonly capabilities?: Readonly<Record<string, unknown>>;
}

export interface IProviderEntry<TClient = unknown> extends IEntry {
  factory(options?: Readonly<Record<string, unknown>>): TClient | Promise<TClient>;
}

export interface IHarnessEntry<THarness = unknown> extends IEntry {
  readonly capabilities?: Readonly<Record<string, unknown>>;
  factory(options?: Readonly<Record<string, unknown>>): THarness | null | Promise<THarness | null>;
}

export interface IProjectTypeMatch {
  readonly kind: string;
  readonly detected?: Readonly<Record<string, unknown>>;
}

export interface IProjectTypeEntry extends IEntry {
  readonly priority?: number;
  detect(path: string): IProjectTypeMatch | null | Promise<IProjectTypeMatch | null>;
}

export interface IToolCall {
  readonly signal: AbortSignal;
  readonly extras?: Readonly<Record<string, unknown>>;
}

export interface IToolEntry extends IEntry {
  readonly access?: "read" | "write";
  readonly approval?: "call";
  /** Time limit of one call in seconds. Unset: the agent default applies. */
  readonly timeoutSeconds?: number;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly workspace?: (where: { readonly conversationId: string | null }) => string;
  readonly folders?: (where?: { readonly conversationId: string | null }) => readonly { readonly path: string; readonly access: "ask" | "full" }[];
  readonly shell?: string;
  readonly unasked?: (input: Readonly<Record<string, unknown>>, session?: { readonly allow: readonly string[]; readonly conversationId: string | null }) => boolean;
  handler(input: Record<string, unknown>, call: IToolCall): unknown;
}

export interface ISkillEntry extends IEntry {
  readonly inputs?: Readonly<Record<string, string>>;
  render(inputs?: Readonly<Record<string, string>>): string;
  invoke?(invocation: { readonly arguments?: string; readonly sessionId?: string; readonly appendArguments?: boolean }): string;
  readonly userInvocable?: boolean;
  readonly allowedTools?: readonly string[];
}

export interface IAgentRequires {
  readonly skills: readonly { readonly name: string; readonly hash?: string }[];
  readonly mcp: readonly string[];
  readonly tools: readonly string[];
}

export interface IAgentEntry extends IEntry {
  readonly definition: Readonly<Record<string, unknown>>;
  readonly revision: string;
  readonly origin: string;
  readonly canEdit: boolean;
  readonly path: string;
  readonly requires: IAgentRequires;
  readonly instructionsText?: string;
}

export interface IPromptParameter {
  readonly name: string;
  readonly required: boolean;
  readonly description: string;
}

export interface IPromptEntry extends IEntry {
  readonly template: string;
  readonly parameters: readonly IPromptParameter[];
}

export const CommandKind = { Action: "action", Client: "client" } as const;
export type CommandKind = (typeof CommandKind)[keyof typeof CommandKind];

export const CommandAccess = { Read: "read", Write: "write", Admin: "admin" } as const;
export type CommandAccess = (typeof CommandAccess)[keyof typeof CommandAccess];

export const CommandRequires = { View: "view", Run: "run", Admin: "admin" } as const;
export type CommandRequires = (typeof CommandRequires)[keyof typeof CommandRequires];

export const CommandOrigin = { Builtin: "builtin", Plugin: "plugin" } as const;
export type CommandOrigin = (typeof CommandOrigin)[keyof typeof CommandOrigin];

export const UserPromptOrigin = { Shipped: "shipped", User: "user", Workspace: "workspace", Plugin: "plugin" } as const;
export type UserPromptOrigin = (typeof UserPromptOrigin)[keyof typeof UserPromptOrigin];

export const CommandArgumentType = { String: "string", Number: "number", Boolean: "boolean", Enum: "enum", Session: "session", File: "file" } as const;
export type CommandArgumentType = (typeof CommandArgumentType)[keyof typeof CommandArgumentType];

export interface ICommandArgument {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly type: CommandArgumentType;
  readonly choices?: readonly string[];
}

export interface ICommandContext {
  readonly sessionId: string;
  readonly caller: unknown;
  readonly host: unknown;
  readonly signal?: AbortSignal;
}

export type ICommandOutcome =
  | { readonly ok: true; readonly message: string; readonly effects: readonly string[] }
  | { readonly ok: false; readonly message: string };

export type CommandValues = Readonly<Record<string, string | number | boolean>>;

export interface ICommandEntry extends IEntry {
  readonly kind: CommandKind;
  readonly description: string;
  readonly arguments?: readonly ICommandArgument[];
  readonly argumentHint?: string;
  readonly requires?: CommandRequires;
  readonly access: CommandAccess;
  readonly confirm?: boolean;
  readonly modelInvocable?: false;
  readonly origin?: CommandOrigin;
  readonly name?: string;
  readonly handler?: (values: CommandValues, context: ICommandContext) => ICommandOutcome | Promise<ICommandOutcome>;
  readonly clientAction?: string;
}

export interface IUserPromptEntry extends IEntry {
  readonly description: string;
  readonly template: string;
  readonly arguments?: readonly ICommandArgument[];
  readonly argumentHint?: string;
  readonly origin?: UserPromptOrigin;
  readonly override?: boolean;
  readonly name?: string;
  readonly file?: string;
}

export interface IWorkspaceUserPrompt {
  readonly id: string;
  readonly entry: IUserPromptEntry;
}

export interface IUserPromptsWorkspaceService {
  read(workspace: string): { readonly prompts: readonly IWorkspaceUserPrompt[]; readonly refused: readonly string[] };
}

export interface IClockService {
  now(): Date;
  sleep(seconds: number): Promise<void>;
  readonly timeZone?: string;
}

export interface IEmbeddingService {
  readonly model: string | null;
}

export interface IAccessService {
  readonly policy: object;
}

export interface IScreenService {
  readonly text: (text: string) => string;
}

export interface ITraceStoreService {
  readonly settings: object;
}

export interface IDataService {
  collection(plugin: string, manifest: unknown): Promise<unknown>;
}

export interface IPluginEventView {
  readonly seq: number;
  readonly id: string;
  readonly type: string;
  readonly source: string;
  readonly subject: string | null;
  readonly time: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface IEventsService {
  publish(plugin: string, type: string, data: Record<string, unknown>, within?: object): Promise<void>;
  subscribe(
    plugin: string,
    topics: readonly string[],
    onEvent: (event: IPluginEventView) => void,
    options?: { after?: number; signal?: AbortSignal },
  ): () => void;
}

export interface ITenantService {
  readonly tenant: string;
}

export interface IStorageService {
  readonly kind: string;
}

export interface IFilesService {
  readonly kind: string;
  readonly store: object;
}

export interface IExtractorsService {
  readonly kind: string;
  readonly registry: object;
}

export interface IAuthService {
  readonly authenticators: readonly string[];
  readonly auth: object;
}

export interface ISecretsService {
  readonly schemes: readonly string[];
  readonly store: object;
}

export type IVersionKind = "agent" | "prompt" | "skill" | "mcp_server" | "ui_plugin" | "browser_profile" | "computer_profile";

export interface IVersionRecordOptions {
  readonly author?: string | null;
  readonly source: string;
  readonly note?: string | null;
  readonly parentVersion?: number | null;
  readonly renamedFrom?: string | null;
  readonly restoredFrom?: number | null;
}

export interface IVersionRecordResult {
  readonly version: number | null;
  readonly changed: boolean;
  readonly history?: "skipped_too_large";
}

export interface IVersionApplyContext {
  readonly author: string | null;
  readonly note: string | null;
  readonly restoredFrom: number;
  readonly latestVersion: number | null;
  readonly latestHash: string | null;
}

export interface IVersionApplier {
  readonly tombstones?: boolean;
  apply(key: string, content: Readonly<Record<string, unknown>> | null, ctx: IVersionApplyContext): Promise<void>;
}

export interface IVersionRegistration {
  readonly applier: IVersionApplier;
  readonly scrub?: (content: Readonly<Record<string, unknown>>) => { readonly content: Record<string, unknown>; readonly redacted: boolean };
  readonly hashOf?: (content: Readonly<Record<string, unknown>> | null) => string;
}

export interface IVersionsService {
  record(kind: IVersionKind, key: string, content: Readonly<Record<string, unknown>> | null, options: IVersionRecordOptions): Promise<IVersionRecordResult>;
  register(kind: IVersionKind, registration: IVersionRegistration): void;
  restore?(kind: IVersionKind, key: string, version: number, options: { readonly author: string | null; readonly note: string | null }): Promise<IVersionRecordResult>;
}

export interface IUiEntry extends IEntry {
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly origin?: "user";
  readonly status?: "preview" | "active";
  readonly module?: { readonly plugin: string; readonly file: string; readonly css?: string; readonly hash: string; readonly scope?: readonly string[] };
}
