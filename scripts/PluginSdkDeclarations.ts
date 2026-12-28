/** The single Cordis runtime the host owns; the SDK stays a peer of it. */
export const CORDIS = "@deepseek-ai/cordis";

export const SDK_DECLARATION_FILE = "index.d.ts";

const HEADER = "// Generated from @agent-harness/plugin-sdk; read only, do not edit.\n";

/**
 * The self-contained public declarations of the plugin SDK.
 *
 * The SDK entry re-exports the kernel authoring surface, the hook and
 * assignment authoring helpers, the Wave 2 entry/registry surface (agents,
 * commands, skills, prompts and project types), a few `core`/`agent` leaf
 * helpers and the clock seam, but the internal packages (`@agent-harness/kernel`,
 * `@agent-harness/core`, `@agent-harness/agent`, `@agent-harness/protocol`) are
 * private and never published. A consumer that links the released bundle cannot
 * resolve those specifiers, so the declarations inline their public shapes
 * instead of re-exporting them. `Service` and `Context` stay re-exports of the
 * one Cordis runtime the host owns (the package declares Cordis as a peer).
 */
export function sdkDeclarations(): string {
  return `${HEADER}import type { Context } from "${CORDIS}";

export { Service, Context } from "${CORDIS}";

// ---------------------------------------------------------------------------
// Kernel entries: the registry rows a plugin authors and the services it injects.
// ---------------------------------------------------------------------------

export interface IEntry {
  readonly version?: string;
  readonly description?: string;
}

export type GitRunnerLike = (args: readonly string[], cwd?: string) => string | Promise<string>;
export declare function runGitAsync(args: readonly string[], cwd?: string, options?: {timeoutMs?: number}): Promise<string>;
export type ProbeResult =
  | { readonly kind: "repo"; readonly root: string; readonly branch: string | null; readonly defaultBranch: string | null; readonly linkedWorktree: boolean; readonly mainCheckout: string | null }
  | { readonly kind: "not-repo"; readonly bare: boolean }
  | { readonly kind: "indeterminate"; readonly marker: string | null; readonly why: "not_found" | "timed_out" }
  | { readonly kind: "error"; readonly message: string };

export interface IParsedRemote {
  readonly protocol: "ssh" | "https" | "http" | "git";
  readonly host: string;
  readonly port: number | null;
  readonly user: string | null;
  readonly owner: string;
  readonly repo: string;
  readonly forge: string | null;
}

export interface IRemote {
  readonly name: string;
  readonly url: string;
  readonly parsed: IParsedRemote | null;
}

export declare function probeGitAsync(path: string, options?: {runGit?: GitRunnerLike}): Promise<ProbeResult>;
export declare function parseRemoteUrl(url: string): IParsedRemote | null;
export declare function readRemotes(root: string, run?: GitRunnerLike): Promise<IRemote[]>;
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

export declare const CommandKind: {
  readonly Action: "action";
  readonly Client: "client";
};
export type CommandKind = (typeof CommandKind)[keyof typeof CommandKind];

export declare const CommandAccess: {
  readonly Read: "read";
  readonly Write: "write";
  readonly Admin: "admin";
};
export type CommandAccess = (typeof CommandAccess)[keyof typeof CommandAccess];

export declare const CommandRequires: {
  readonly View: "view";
  readonly Run: "run";
  readonly Admin: "admin";
};
export type CommandRequires = (typeof CommandRequires)[keyof typeof CommandRequires];

export declare const CommandOrigin: {
  readonly Builtin: "builtin";
  readonly Plugin: "plugin";
};
export type CommandOrigin = (typeof CommandOrigin)[keyof typeof CommandOrigin];

export declare const UserPromptOrigin: {
  readonly Shipped: "shipped";
  readonly User: "user";
  readonly Workspace: "workspace";
  readonly Plugin: "plugin";
};
export type UserPromptOrigin = (typeof UserPromptOrigin)[keyof typeof UserPromptOrigin];

export declare const CommandArgumentType: {
  readonly String: "string";
  readonly Number: "number";
  readonly Boolean: "boolean";
  readonly Enum: "enum";
  readonly Session: "session";
  readonly File: "file";
};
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

export interface IClock {
  now(): Date;
  sleep(seconds: number): Promise<void>;
  readonly timeZone?: string;
}

// ---------------------------------------------------------------------------
// Wave 3 infrastructure seams: auth, secrets and storage.
// ---------------------------------------------------------------------------

export interface IStorageService {
  readonly kind: string;
}

export interface IAuthService {
  readonly authenticators: readonly string[];
  readonly auth: object;
}

export interface ISecretsService {
  readonly schemes: readonly string[];
  readonly store: object;
}

export declare function liveClock(ctx: Context): IClockService;
export declare function modulesOf(ctx: Context): Readonly<Record<string, object>>;

export declare const AiCallerKind: {
  readonly User: "user";
  readonly Service: "service";
};
export type AiCallerKind = (typeof AiCallerKind)[keyof typeof AiCallerKind];
export declare const AiCallerSchema: IZodParse<AiCaller>;

export interface IAuthCredential {
  readonly kind: "bearer";
  readonly token: string;
  readonly source?: string | null;
}

export type AuthScope = string;

export interface ITokenLimits {
  readonly requestsPerMinute: number | null;
  readonly maxOutputTokens: number | null;
  readonly allowedModels: readonly string[] | null;
  readonly dailyUsd: number | null;
}

export interface IAuthResult {
  readonly ok: true;
  readonly caller: AiCaller;
  readonly tenant: string;
  readonly scopes: readonly string[];
  readonly tokenId: string | null;
  readonly limits?: ITokenLimits;
  readonly by: string;
}

export type AuthRefusalCode = "auth_invalid" | "token_expired" | "token_revoked";

export interface IAuthRefusal {
  readonly ok: false;
  readonly code: AuthRefusalCode;
  readonly message: string;
}

export interface IAuthenticator {
  readonly name: string;
  recognises(credential: IAuthCredential): boolean;
  authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal>;
}

export interface IAuth {
  authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal>;
  authenticators(): readonly string[];
}

export interface ISecretRef {
  readonly raw: string;
  readonly scheme: string;
  readonly path: string;
}

export declare function parseSecretRef(value: string): ISecretRef | null;
export declare function isSecretRef(value: string): boolean;

export interface ISecretScope {
  readonly tenant: string;
  readonly callerId?: string | null;
}

export interface ISecretProvider {
  readonly scheme: string;
  resolve(ref: ISecretRef, scope: ISecretScope): Promise<string | null>;
}

export interface ISecretStore {
  resolve(ref: string | ISecretRef, scope: ISecretScope): Promise<string>;
  tryResolve(ref: string | ISecretRef, scope: ISecretScope): Promise<string | null>;
  schemes(): readonly string[];
}

export interface ISecretRedactor {
  register(name: string, value: string): boolean;
  scrub(text: string): string;
}

export type SecretErrorCode =
  | "secret_not_found"
  | "secret_store_unavailable"
  | "bad_secret_reference"
  | "plaintext_secret_refused"
  | "gateway_sign_in_required";

export declare class SecretError extends Error {
  readonly code: SecretErrorCode;
  constructor(code: SecretErrorCode, message: string);
}

export declare const SecretScope: { readonly Tenant: "tenant"; readonly User: "user" };
export type SecretScope = (typeof SecretScope)[keyof typeof SecretScope];

export interface SecretRow {
  readonly id: string;
  readonly tenant: string;
  readonly scope: SecretScope;
  readonly ownerId: string;
  readonly name: string;
  readonly ciphertext: string;
  readonly nonce: string;
  readonly keyVersion: number;
  readonly createdBy: string;
  readonly createdAt: Date | null;
  readonly rotatedAt: Date | null;
  readonly lastUsedAt: Date | null;
}

export type SecretMeta = Readonly<Pick<SecretRow, "ciphertext" | "nonce">>;

export interface SecretKeyRow {
  readonly tenant: string;
  readonly keyVersion: number;
  readonly wrappedKey: string;
  readonly nonce: string;
  readonly createdAt: Date | null;
  readonly retiredAt: Date | null;
}

type SecretInit<T, K extends keyof T> = Pick<T, K> & Partial<Omit<T, K>>;

export declare function newSecretRow(
  init: SecretInit<SecretRow, "tenant" | "scope" | "ownerId" | "name" | "ciphertext" | "nonce" | "keyVersion" | "createdBy">,
): SecretRow;

export declare function newSecretKeyRow(
  init: SecretInit<SecretKeyRow, "tenant" | "keyVersion" | "wrappedKey" | "nonce">,
): SecretKeyRow;

export interface ApiToken {
  readonly id: string;
  readonly tenant: string;
  readonly callerId: string;
  readonly callerKind: AiCallerKind;
  readonly callerName: string | null;
  readonly name: string;
  readonly secretHash: string;
  readonly pepperVersion: number;
  readonly scopes: readonly string[];
  readonly createdBy: string;
  readonly createdAt: Date | null;
  readonly lastUsedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
  readonly requestsPerMinute: number | null;
  readonly maxOutputTokens: number | null;
  readonly allowedModels: readonly string[] | null;
  readonly dailyUsd: number | null;
}

export type ApiTokenInfo = Readonly<Omit<ApiToken, "secretHash">>;

export declare function newApiTokenRecord(
  init: Pick<ApiToken, "id" | "tenant" | "callerId" | "callerKind" | "name" | "secretHash" | "scopes" | "createdBy"> &
    Partial<Omit<ApiToken, "id" | "tenant" | "callerId" | "callerKind" | "name" | "secretHash" | "scopes" | "createdBy">>,
): ApiToken;

export declare class SessionForbidden extends Error {
  readonly code: string;
  constructor(code: string, message: string, detail?: Readonly<Record<string, unknown>> | null);
}

export declare class SessionNotFound extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}

export declare class SessionRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}

export declare function canAdminTenant(
  policy: { readonly visibility(caller: AiCaller): { readonly everything: boolean; readonly tenant: string | null } },
  caller: AiCaller,
  tenant: string,
): boolean;

export interface SessionEnv {
  readonly uow: ISessionUnitOfWork;
  readonly [key: string]: unknown;
}

export type StorageCapabilities = {
  readonly rowLocks: boolean;
  readonly skipLocked: boolean;
  readonly concurrentUnits: boolean;
  readonly multiProcess: boolean;
};

export type StorageOptions = {
  readonly clock?: IClock;
  readonly allowDowngrade?: boolean;
  readonly busyMs?: number;
  readonly immediate?: boolean;
  readonly modules?: Readonly<Record<string, object>>;
  readonly poolSize?: number;
  readonly warn?: (message: string) => void;
  readonly schema?: string;
  readonly vectorIndex?: "brute_force" | "pgvector";
  readonly pgvectorDimensions?: readonly number[];
};

export type ReadUnitMode = "snapshot" | "autocommit";

export interface ISessionUnitOfWork extends AsyncDisposable {
  readonly apiTokens?: unknown;
  afterCommit?(fn: () => void): void;
  commit(): Promise<void>;
  outside<T>(fn: () => Promise<T>): Promise<T>;
  rollback(): Promise<void>;
  readonly [repository: string]: unknown;
}

export interface IStorage extends AsyncDisposable {
  readonly orm: string;
  readonly database: string;
  readonly capabilities: StorageCapabilities;
  createSchema(): Promise<void>;
  unitOfWork(label?: string): Promise<ISessionUnitOfWork>;
  readOnlyUnit?(label?: string, mode?: ReadUnitMode): Promise<ISessionUnitOfWork>;
  eventWake?(onWake: () => void, onState?: (listening: boolean) => void): Promise<() => void>;
  close(): Promise<void>;
}

export declare function openStorage(url?: string, options?: StorageOptions): Promise<IStorage>;

export interface IClockService {
  now(): Date;
  sleep(seconds: number): Promise<void>;
  readonly timeZone?: string;
}

// ---------------------------------------------------------------------------
// Registry services: the Context keys a plugin injects to author entries.
// ---------------------------------------------------------------------------

export interface IRegistryRow<T> {
  readonly id: string;
  readonly entry: T;
  readonly owner?: string;
}

export interface Registry<T> {
  register(id: string, entry: T, ctx: Context): () => void;
  get(id: string): T | undefined;
  has(id: string): boolean;
  require(id: string): T;
  list(): readonly IRegistryRow<T>[];
  ids(): readonly string[];
  readonly revision: number;
}

declare module "${CORDIS}" {
  interface Context {
    readonly tools: Registry<IToolEntry>;
    readonly skills: Registry<ISkillEntry>;
    readonly agents: Registry<IAgentEntry>;
    readonly commands: Registry<ICommandEntry>;
    readonly prompts: Registry<IPromptEntry>;
    readonly userPrompts: Registry<IUserPromptEntry>;
    readonly projectTypes: Registry<IProjectTypeEntry>;
    readonly userPromptsWorkspace: IUserPromptsWorkspaceService;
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

// ---------------------------------------------------------------------------
// Last-good sets and file watching.
// ---------------------------------------------------------------------------

export declare const LastGoodPhase: {
  readonly Loading: "loading";
  readonly Serving: "serving";
  readonly Refusing: "refusing";
};
export type LastGoodPhase = (typeof LastGoodPhase)[keyof typeof LastGoodPhase];

export type LastGoodState<K, V, R> =
  | { readonly phase: typeof LastGoodPhase.Loading }
  | { readonly phase: typeof LastGoodPhase.Serving; readonly good: ReadonlyMap<K, V> }
  | { readonly phase: typeof LastGoodPhase.Refusing; readonly good: ReadonlyMap<K, V>; readonly refusals: ReadonlyMap<K, R> };

export declare class LastGoodSet<K, V, R extends { readonly message: string }> {
  constructor(options: {
    readonly announce: (refusal: R, key: K) => void;
    readonly same?: (held: V, next: V) => boolean;
    readonly memory?: number;
  });
  get state(): LastGoodState<K, V, R>;
  get good(): ReadonlyMap<K, V>;
  apply(good: ReadonlyMap<K, V>): LastGoodState<K, V, R>;
  refuse(refused: ReadonlyMap<K, R>): LastGoodState<K, V, R>;
  read(read: { readonly good: ReadonlyMap<K, V>; readonly refused: ReadonlyMap<K, R> }): LastGoodState<K, V, R>;
}

export declare function watchFiles(ctx: Context, targets: readonly string[], onChange: () => void, debounceMs?: number): void;

// ---------------------------------------------------------------------------
// Agents: scope, definition, parsing and serialization.
// ---------------------------------------------------------------------------

export declare const AgentScope: {
  readonly Shipped: "shipped";
  readonly User: "user";
  readonly Project: "project";
  readonly Bundle: "bundle";
};
export type AgentScope = (typeof AgentScope)[keyof typeof AgentScope];

export type AgentAccess = "read" | "write" | "delete";

export interface AgentInlineSkill {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly files?: Readonly<Record<string, string>>;
}

export type AgentSkillEntry = string | { readonly name: string; readonly hash?: string } | AgentInlineSkill;

export interface AgentTools {
  readonly enabled?: readonly string[];
  readonly access?: AgentAccess;
}

export interface AgentLimits {
  readonly maxSteps?: number;
  readonly maxTotalTokens?: number;
  readonly maxSeconds?: number;
  readonly maxCostUsd?: number;
  readonly maxOperationTokens?: number;
}

export interface AgentApprovals {
  readonly autoApprove?: AgentAccess;
}

export type AiReasoningEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent";

export type AgentDefinition = {
  readonly version: 1;
  readonly agent: string;
  readonly description: string;
  readonly instructions?: string;
  readonly instructionsFile?: string;
  readonly personality?: string;
  readonly model?: string;
  readonly reasoning?: AiReasoningEffort;
  readonly skills?: readonly AgentSkillEntry[];
  readonly bootstrap_skill?: string;
  readonly mcp?: readonly string[];
  readonly tools?: AgentTools;
  readonly limits?: AgentLimits;
  readonly approvals?: AgentApprovals;
  readonly assignableAgents?: readonly string[];
  readonly delegates?: readonly string[];
  readonly deny_commands?: readonly string[];
  readonly shell_profile?: "default" | "read_only";
  readonly browser_profile?: string;
  readonly computer_profile?: string;
}

export interface AgentFileError {
  readonly path: string;
  readonly message: string;
}

export interface AgentParsed {
  readonly definition: AgentDefinition;
  readonly revision: string;
  readonly requires: {
    readonly skills: readonly { readonly name: string; readonly hash?: string }[];
    readonly mcp: readonly string[];
    readonly tools: readonly string[];
  };
}

export type AgentParseResult = ({ readonly ok: true } & AgentParsed) | { readonly ok: false; readonly errors: readonly AgentFileError[] };

export declare function checkAgent(raw: unknown, scope?: AgentScope): AgentParseResult;

export declare function parseAgentYaml(source: string, scope?: AgentScope): AgentParseResult;

export declare function agentToYaml(definition: AgentDefinition): string;

export declare const DEFAULT_PROJECT_AGENT: "assistant";

// ---------------------------------------------------------------------------
// Commands, operations and shared error/ÃƒÂ¢Ã¢â€šÂ¬Ã‚Â¦ names.
// ---------------------------------------------------------------------------

export declare const TEST_CHAT_MESSAGES_COMMAND: "test-chat-messages";

export declare const USER_PROMPT_NAME: RegExp;

export declare function commandNameMatchesAny(patterns: readonly string[], name: string): boolean;

export declare const SessionActionErrorCode: {
  readonly Busy: "session_busy";
  readonly UnknownOperation: "unknown_operation";
  readonly OperationNotRunnable: "operation_not_runnable";
  readonly NothingToRun: "nothing_to_run";
  readonly OperationFailed: "operation_failed";
  readonly NoWorkspace: "no_workspace";
  readonly InvalidExportName: "invalid_export_name";
};
export type SessionActionErrorCode = (typeof SessionActionErrorCode)[keyof typeof SessionActionErrorCode];

export interface IOperationEntry {
  readonly id: string;
  readonly aspect: string;
  readonly operation: string;
  readonly promptId: string;
  readonly endpoints: readonly string[];
  readonly defaults: Readonly<Record<string, unknown>>;
  readonly enabled: boolean;
  readonly inherits: boolean;
  readonly optionsSchema: unknown;
  readonly optionDefaults: Readonly<Record<string, unknown>>;
}

export type OperationId =
  | "title.generate"
  | "memory.extract"
  | "memory.recall"
  | "memory.resolve"
  | "decisions.decide"
  | "decisions.classify"
  | "permission.check"
  | "summaries.session"
  | "compaction.context"
  | "summaries.turn"
  | "summaries.commit"
  | "catalogue.select";

export declare const OPERATIONS: Readonly<Record<OperationId, IOperationEntry>>;

export type OperationPromptId =
  | "op_title_generate"
  | "op_memory_extract"
  | "op_memory_recall"
  | "op_memory_resolve"
  | "op_decisions_decide"
  | "op_decisions_classify"
  | "op_decide"
  | "op_summaries_session"
  | "op_summaries_turn"
  | "op_summaries_commit"
  | "op_catalogue_select";

export declare const OPERATION_PROMPT_IDS: readonly OperationPromptId[];

export declare const AiErrorCode: {
  readonly VersionRecordFailed: "version_record_failed";
  readonly [name: string]: string;
};
export type AiErrorCode = (typeof AiErrorCode)[keyof typeof AiErrorCode];

export interface AiCaller {
  readonly id: string;
  readonly name: string | null;
  readonly kind: "user" | "service";
}

// ---------------------------------------------------------------------------
// Skill origins, references and the synchronous-call registry.
// ---------------------------------------------------------------------------

export declare const SkillOrigin: {
  readonly User: "user";
  readonly Internal: "internal";
  readonly Shipped: "shipped";
  readonly Claude: "claude";
  readonly Dsh: "dsh";
  readonly Agents: "agents";
  readonly Codex: "codex";
  readonly Antigravity: "antigravity";
};
export type SkillOrigin = (typeof SkillOrigin)[keyof typeof SkillOrigin];

export declare const EXTERNAL_SKILL_ORIGINS: readonly ExternalSkillOrigin[];

export type ExternalSkillOrigin = "dsh" | "agents" | "antigravity" | "claude" | "codex";

export declare const SkillReferenceStatus: {
  readonly Found: "found";
  readonly Disabled: "disabled";
  readonly Missing: "missing";
  readonly Ambiguous: "ambiguous";
};
export type SkillReferenceStatus = (typeof SkillReferenceStatus)[keyof typeof SkillReferenceStatus];

export declare const SkillReferenceSource: {
  readonly Declared: "declared";
  readonly Detected: "detected";
  readonly Own: "own";
};
export type SkillReferenceSource = (typeof SkillReferenceSource)[keyof typeof SkillReferenceSource];

export declare function syncCall<T>(label: string, run: () => T): T;

// ---------------------------------------------------------------------------
// Prompts and skills: the parsed shapes and their schemas.
// ---------------------------------------------------------------------------

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface AiPromptParameter {
  readonly name: string;
  readonly required: boolean;
  readonly description: string;
}

export interface AiPrompt {
  readonly name: string;
  readonly description: string;
  readonly template: string;
  readonly parameters: readonly AiPromptParameter[];
}

export interface AiTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface AiSkill {
  readonly name: string;
  readonly description: string;
  readonly template: string;
  readonly parameters: readonly AiPromptParameter[];
  readonly directory: string;
  readonly tools: readonly AiTool[];
  readonly references: readonly AiPrompt[];
  readonly license: string | null;
  readonly compatibility: string | Readonly<Record<string, JsonValue>> | null;
  readonly metadata: Readonly<Record<string, JsonValue>> | null;
  readonly allowedTools: readonly string[] | null;
  readonly disableModelInvocation: boolean;
  readonly userInvocable: boolean;
  readonly forked: boolean;
  readonly agent: string | null;
  readonly paths: readonly string[];
  readonly whenToUse: string | null;
  readonly hiddenWhenToolsLoaded: readonly string[];
  readonly argumentHint: string | null;
  readonly loading: "inline" | "on_demand";
  readonly files: Readonly<Record<string, string>>;
}

interface IZodParse<T> {
  parse(value: unknown): T;
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false; readonly error: { readonly issues: readonly { readonly message: string }[] } };
}

export declare const AiPromptSchema: IZodParse<AiPrompt>;

export declare const AiSkillSchema: IZodParse<AiSkill>;

// ---------------------------------------------------------------------------
// Projects: the repo kind a project type detects.
// ---------------------------------------------------------------------------

export declare const ProjectRepoKind: {
  readonly Git: "git";
  readonly Folder: "folder";
};
export type ProjectRepoKind = (typeof ProjectRepoKind)[keyof typeof ProjectRepoKind];

// ---------------------------------------------------------------------------
// Agent skill authoring: invoke, render and the writer/script services.
// ---------------------------------------------------------------------------

export type SkillShell = (command: string, cwd: string) => string;

export interface ISkillInvocation {
  readonly arguments?: string;
  readonly sessionId?: string;
  readonly appendArguments?: boolean;
  readonly shell?: SkillShell;
}

export declare function skillArgumentWords(text: string): string[];

export declare function aiSkillRender(skill: AiSkill, inputs?: Readonly<Record<string, string>>): string;

export declare function aiSkillInvoke(skill: AiSkill, invocation?: ISkillInvocation): string;

export declare function fnmatchCase(name: string, pattern: string): boolean;

export type SkillWriterScope = "user" | "project";

export interface ISkillWriterService {
  create(input: {
    readonly scope: SkillWriterScope;
    readonly projectRoot: string | null;
    readonly name: string;
    readonly description: string;
    readonly whenToUse?: string;
    readonly body: string;
    readonly tools?: readonly string[];
    readonly files?: Readonly<Record<string, string>>;
    readonly author: string | null;
  }): Promise<{ readonly folder: string }>;
  remove(input: { readonly scope: SkillWriterScope; readonly projectRoot: string | null; readonly name: string }): Promise<void>;
  unlinkTool(input: { readonly name: string; readonly skill: string; readonly scope: SkillWriterScope; readonly projectRoot: string | null }): Promise<{ readonly removed: boolean }>;
  has(name: string, scope: SkillWriterScope, projectRoot: string | null): boolean;
}

export interface IScriptToolsService {
  createTools?(
    scope: "user" | "project",
    projectRoot: string | null,
    tools: readonly { readonly manifest: Record<string, unknown>; readonly source: string }[],
    author: string | null,
    skill: string | null,
  ): Promise<string[]>;
  deleteTools?(scope: "user" | "project", projectRoot: string | null, names: readonly string[]): Promise<void>;
  unlinkSkill?(skill: string, scope: "user" | "project", projectRoot: string | null): Promise<string[]>;
}

// ---------------------------------------------------------------------------
// The operation prompts namespace (core/operations/Prompts).
// ---------------------------------------------------------------------------

export declare const Prompts: {
  readonly PREAMBLE: string;
  readonly SUMMARIZE_UPDATE_RULE: string;
  readonly TITLE_PROMPT: AiPrompt;
  readonly SUMMARIZE_PROMPT: AiPrompt;
  readonly TURN_SUMMARY_PROMPT: AiPrompt;
  readonly COMMIT_SUMMARY_PROMPT: AiPrompt;
  readonly FACT_EXTRACTION_PROMPT: AiPrompt;
  readonly MEMORY_RECALL_PROMPT: AiPrompt;
  readonly MEMORY_RESOLVE_PROMPT: AiPrompt;
  readonly CLASSIFY_PROMPT: AiPrompt;
  readonly DECIDE_PROMPT: AiPrompt;
  readonly PERMISSION_CHECK_PROMPT: AiPrompt;
  readonly CATALOG_SELECT_PROMPT: AiPrompt;
  systemOf(chosenPrompt: AiPrompt | string | null | undefined, defaultPrompt: AiPrompt, values: Readonly<Record<string, string>>): string;
};

// ---------------------------------------------------------------------------
// Hooks and assignment options.
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Leaf helpers.
// ---------------------------------------------------------------------------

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
