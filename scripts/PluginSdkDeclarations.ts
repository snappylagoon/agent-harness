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

export type SecretMeta = Readonly<Omit<SecretRow, "ciphertext" | "nonce">>;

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

export interface IApiTokens {
  create(token: ApiToken): Promise<void>;
  getForAuth(id: string): Promise<ApiToken | null>;
  list(tenant: string, options?: { readonly callerId?: string }): Promise<ApiTokenInfo[]>;
  touch(id: string, at: Date): Promise<void>;
  revoke(id: string, at: Date): Promise<boolean>;
}

export interface SecretKey {
  readonly tenant: string;
  readonly scope: SecretScope;
  readonly ownerId: string;
  readonly name: string;
}

export interface SecretValuePatch {
  readonly name?: string;
  readonly ciphertext: string;
  readonly nonce: string;
  readonly keyVersion: number;
  readonly createdBy?: string;
  readonly rotatedAt?: Date | null;
}

export interface ISecrets {
  add(row: SecretRow): Promise<void>;
  getForUse(key: SecretKey): Promise<SecretRow | null>;
  find(key: SecretKey): Promise<SecretMeta | null>;
  list(tenant: string, scope: SecretScope, ownerId: string): Promise<SecretMeta[]>;
  listByTenant(tenant: string): Promise<SecretMeta[]>;
  replace(tenant: string, id: string, patch: SecretValuePatch): Promise<boolean>;
  delete(key: SecretKey): Promise<boolean>;
  touch(tenant: string, id: string, at: Date): Promise<void>;
}

export interface ISecretKeys {
  ensure(row: SecretKeyRow): Promise<SecretKeyRow>;
  get(tenant: string, keyVersion: number): Promise<SecretKeyRow | null>;
  current(tenant: string): Promise<SecretKeyRow | null>;
  list(tenant: string): Promise<SecretKeyRow[]>;
  listAll(): Promise<SecretKeyRow[]>;
  rewrap(tenant: string, keyVersion: number, wrappedKey: string, nonce: string): Promise<void>;
  retire(tenant: string, keyVersion: number, at: Date): Promise<void>;
}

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
  readonly clock: IClock;
  readonly access: IAccessPolicy;
  readonly [key: string]: unknown;
}

export interface IAccessPolicy {
  readonly visibility(caller: AiCaller): { readonly everything: boolean; readonly tenant: string | null };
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
  readonly apiTokens: IApiTokens;
  readonly secrets: ISecrets;
  readonly secretKeys: ISecretKeys;
  readonly messages: ISessionMessageRepository;
  readonly memories: ISessionMemoryRepository;
  readonly usage: ISessionUsageRepository;
  readonly turns: ISessionTurnRepository;
  readonly jobs: ISessionJobRepository;
  readonly sessions: ISessionRepository;
  readonly approvalAsks: ISessionApprovalAskRepository;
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
  ids(): string[];
  readonly revision: number;
}

declare module "${CORDIS}" {
  interface Events {
    "provenance/recorded"(record: IProvenanceRecord): void;
  }
  interface Context {
    readonly tools: Registry<IToolEntry>;
    readonly skills: Registry<ISkillEntry>;
    readonly agents: Registry<IAgentEntry>;
    readonly commands: Registry<ICommandEntry>;
    readonly prompts: Registry<IPromptEntry>;
    readonly userPrompts: Registry<IUserPromptEntry>;
    readonly projectTypes: Registry<IProjectTypeEntry>;
    readonly userPromptsWorkspace: IUserPromptsWorkspaceService;
    readonly models: Registry<IModelEntry>;
    readonly harnesses: Registry<IHarnessEntry>;
    readonly storage: IStorageService;
    readonly auth: IAuthService;
    readonly provenance: IProvenanceService;
    readonly secrets: ISecretsService;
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
  readonly DatabaseBusy: "database_busy";
  readonly SelfEditInvalid: "self_edit_invalid";
  readonly SelfEditNotFound: "self_edit_not_found";
  readonly SelfEditConflict: "self_edit_conflict";
  readonly ChecksumMismatch: "checksum_mismatch";
  readonly CursorExpired: "cursor_expired";
  readonly ReactionNotFound: "reaction_not_found";
  readonly ReactionInvalid: "reaction_invalid";
  readonly ReactionDepthExceeded: "reaction_depth_exceeded";
  readonly AutomationScriptNotFound: "automation_script_not_found";
  readonly AutomationResourceNotFound: "automation_resource_not_found";
  readonly BrowserResourceNotFound: "browser_resource_not_found";
  readonly AutomationAuthorizationRequired: "automation_authorization_required";
  readonly LabelConflict: "label_conflict";
  readonly LabelNotFound: "label_not_found";
  readonly InvalidInput: "invalid_input";
  readonly AgentUnresolved: "agent_unresolved";
  readonly ApprovalClaimed: "approval_claimed";
  readonly ApprovalDenied: "approval_denied";
  readonly ApprovalTimeout: "approval_timeout";
  readonly ApproverFailed: "approver_failed";
  readonly AskFailed: "ask_failed";
  readonly AuthInvalid: "auth_invalid";
  readonly AuthNotConfigured: "auth_not_configured";
  readonly AuthRequired: "auth_required";
  readonly BadSecretReference: "bad_secret_reference";
  readonly BudgetSpent: "budget_spent";
  readonly Canceled: "canceled";
  readonly CapabilityDenied: "capability_denied";
  readonly CatalogueUnavailable: "catalogue_unavailable";
  readonly CliApiError: "cli_api_error";
  readonly CliApprovalUnavailable: "cli_approval_unavailable";
  readonly CliNotFound: "cli_not_found";
  readonly CliExitCode: "cli_exit_code";
  readonly CliNoResult: "cli_no_result";
  readonly CliSignedOut: "cli_signed_out";
  readonly CliRouteUnresolvable: "cli_route_unresolvable";
  readonly CliRouteUnsupported: "cli_route_unsupported";
  readonly Closed: "closed";
  readonly ContentFilter: "content_filter";
  readonly ContextOverflow: "context_overflow";
  readonly ContextWindowExceeded: "context_window_exceeded";
  readonly DeferralUnavailable: "deferral_unavailable";
  readonly DailySpendReached: "daily_spend_reached";
  readonly DeniedByRule: "denied_by_rule";
  readonly EmbeddingCount: "embedding_count";
  readonly ExecutorLost: "executor_lost";
  readonly BinaryFile: "binary_file";
  readonly Failed: "failed";
  readonly FakeDown: "fake_down";
  readonly FileLimitReached: "file_limit_reached";
  readonly FileNotFound: "file_not_found";
  readonly FilesNotConfigured: "files_not_configured";
  readonly FileTooLarge: "file_too_large";
  readonly FileUnsupported: "file_unsupported";
  readonly ForbiddenScope: "forbidden_scope";
  readonly GatewaySignInRequired: "gateway_sign_in_required";
  readonly PathNotGranted: "path_not_granted";
  readonly GenerationNotFound: "generation_not_found";
  readonly KindNotImplemented: "kind_not_implemented";
  readonly HarnessCannotSuspend: "harness_cannot_suspend";
  readonly HarnessEndedSilently: "harness_ended_silently";
  readonly HookBlocked: "hook_blocked";
  readonly HostDisposed: "host_disposed";
  readonly ShuttingDown: "shutting_down";
  readonly HttpError: "http_error";
  readonly IncompleteBlock: "incomplete_block";
  readonly IncompleteStream: "incomplete_stream";
  readonly IncompleteToolUse: "incomplete_tool_use";
  readonly InconsistentResponse: "inconsistent_response";
  readonly InconsistentStream: "inconsistent_stream";
  readonly InvalidContext: "invalid_context";
  readonly InvalidOutput: "invalid_output";
  readonly InvalidRequest: "invalid_request";
  readonly MalformedFrame: "malformed_frame";
  readonly MalformedResponse: "malformed_response";
  readonly MalformedToolInput: "malformed_tool_input";
  readonly MissingUsage: "missing_usage";
  readonly ModelNotPulled: "model_not_pulled";
  readonly ModelNotAllowed: "model_not_allowed";
  readonly NoRoute: "no_route";
  readonly NoSession: "no_session";
  readonly NotAnswerable: "not_answerable";
  readonly NotApproved: "not_approved";
  readonly NotAsked: "not_asked";
  readonly NotGranted: "not_granted";
  readonly NothingToRead: "nothing_to_read";
  readonly NothingToSummarize: "nothing_to_summarize";
  readonly OutputTruncated: "output_truncated";
  readonly OutputLimitExceeded: "output_limit_exceeded";
  readonly PlaintextSecretRefused: "plaintext_secret_refused";
  readonly PluginDisabled: "plugin_disabled";
  readonly PluginDataQuota: "plugin_data_quota";
  readonly PluginDataNotFound: "plugin_data_not_found";
  readonly VectorDimensionMismatch: "vector_dimension_mismatch";
  readonly UnknownEmbeddingModel: "unknown_embedding_model";
  readonly EmbeddingDimensionsTooLarge: "embedding_dimensions_too_large";
  readonly EmbeddingProbeFailed: "embedding_probe_failed";
  readonly ProjectConflict: "project_conflict";
  readonly ProjectForbidden: "project_forbidden";
  readonly CommunityRestricted: "community_restricted";
  readonly ProjectNotFound: "project_not_found";
  readonly ProjectPathInvalid: "project_path_invalid";
  readonly ProjectUrlInvalid: "project_url_invalid";
  readonly ProjectCloneFailed: "project_clone_failed";
  readonly ProjectRepoDirty: "project_repo_dirty";
  readonly ProjectOwnerRequired: "project_owner_required";
  readonly ProjectRepoDuplicate: "project_repo_duplicate";
  readonly ProjectRepoNotFound: "project_repo_not_found";
  readonly PromptSnapshotNotFound: "prompt_snapshot_not_found";
  readonly ProjectSlugTaken: "project_slug_taken";
  readonly IssueConflict: "issue_conflict";
  readonly IssueInvalid: "issue_invalid";
  readonly TerminalNotFound: "terminal_not_found";
  readonly TerminalNotShared: "terminal_not_shared";
  readonly TerminalCwdInvalid: "terminal_cwd_invalid";
  readonly TerminalShellNotFound: "terminal_shell_not_found";
  readonly TerminalLimitReached: "terminal_limit_reached";
  readonly TerminalInputTooLarge: "terminal_input_too_large";
  readonly TerminalsNotConfigured: "terminals_not_configured";
  readonly HarnessNotSignedOut: "harness_not_signed_out";
  readonly HarnessNoLoginCommand: "harness_no_login_command";
  readonly HarnessNotInstallable: "harness_not_installable";
  readonly HarnessNoInstallCommand: "harness_no_install_command";
  readonly SpeechNotAvailable: "speech_not_available";
  readonly SpeechConsentRequired: "speech_consent_required";
  readonly SpeechModelMissing: "speech_model_missing";
  readonly SpeechEngineFailed: "speech_engine_failed";
  readonly SpeechSessionBusy: "speech_session_busy";
  readonly SpeechSessionNotFound: "speech_session_not_found";
  readonly SpeechBackpressure: "speech_backpressure";
  readonly SpeechDownloadFailed: "speech_download_failed";
  readonly UnsupportedAudioFormat: "unsupported_audio_format";
  readonly IssueNotFound: "issue_not_found";
  readonly IssueTransitionInvalid: "issue_transition_invalid";
  readonly IssueReviewRequired: "issue_review_required";
  readonly IssueReviewRefused: "issue_review_refused";
  readonly WebhookNotFound: "webhook_not_found";
  readonly InboundHookNotFound: "inbound_hook_not_found";
  readonly InboundHookExists: "inbound_hook_exists";
  readonly InboundHookInvalid: "inbound_hook_invalid";
  readonly WebhookUrlInvalid: "webhook_url_invalid";
  readonly SubagentNotYours: "subagent_not_yours";
  readonly SubagentNotFound: "subagent_not_found";
  readonly SubagentStoppedByPerson: "subagent_stopped_by_person";
  readonly NotASubagent: "not_a_subagent";
  readonly SubagentCapReached: "subagent_cap_reached";
  readonly SubagentTreeFull: "subagent_tree_full";
  readonly DelegateNotYours: "delegate_not_yours";
  readonly DelegateNotFound: "delegate_not_found";
  readonly DelegateStoppedByPerson: "delegate_stopped_by_person";
  readonly NotADelegate: "not_a_delegate";
  readonly DelegateCapReached: "delegate_cap_reached";
  readonly DelegateTreeFull: "delegate_tree_full";
  readonly WorkspaceNameInvalid: "workspace_name_invalid";
  readonly PathTooLong: "path_too_long";
  readonly BaseMissing: "base_missing";
  readonly WorktreeDirty: "worktree_dirty";
  readonly WorktreeHookRefused: "worktree_hook_refused";
  readonly WorktreeInUse: "worktree_in_use";
  readonly TaskFolderMissing: "task_folder_missing";
  readonly TaskFolderWriterBusy: "task_folder_writer_busy";
  readonly TaskFolderRequired: "task_folder_required";
  readonly BranchNotFound: "branch_not_found";
  readonly BranchCheckedOutElsewhere: "branch_checked_out_elsewhere";
  readonly WorkingTreeDirty: "working_tree_dirty";
  readonly SwitchBusy: "switch_busy";
  readonly TurnInProgress: "turn_in_progress";
  readonly NothingToCommit: "nothing_to_commit";
  readonly GitFailed: "git_failed";
  readonly NoModelConfigured: "no_model_configured";
  readonly WorktreeNotFound: "worktree_not_found";
  readonly WorktreeUnmerged: "worktree_unmerged";
  readonly WorktreeAtRisk: "worktree_at_risk";
  readonly ProtectedPath: "protected_path";
  readonly QuestionExpired: "question_expired";
  readonly RateLimited: "rate_limited";
  readonly RoutingFailed: "routing_failed";
  readonly SecretNotFound: "secret_not_found";
  readonly SecretStoreUnavailable: "secret_store_unavailable";
  readonly StreamError: "stream_error";
  readonly StreamIncomplete: "stream_incomplete";
  readonly StreamOutOfOrder: "stream_out_of_order";
  readonly TimedOut: "timed_out";
  readonly Timeout: "timeout";
  readonly TokenAdminRequired: "token_admin_required";
  readonly TokenExpired: "token_expired";
  readonly TokenNotFound: "token_not_found";
  readonly TokenRevoked: "token_revoked";
  readonly ToolCallAsText: "tool_call_as_text";
  readonly ToolsUnavailable: "tools_unavailable";
  readonly UnknownTool: "unknown_tool";
  readonly Unreachable: "unreachable";
  readonly UnresolvableSettings: "unresolvable_settings";
  readonly UnsentMessage: "unsent_message";
  readonly UnsupportedContent: "unsupported_content";
  readonly TurnChangesConflict: "turn_changes_conflict";
  readonly PresenceClientBound: "presence_client_bound";
  readonly UnsupportedKind: "unsupported_kind";
  readonly UnsupportedModel: "unsupported_model";
  readonly UnsupportedSetting: "unsupported_setting";
  readonly UnsupportedSource: "unsupported_source";
  readonly UnsupportedValue: "unsupported_value";
  readonly VersionConflict: "version_conflict";
  readonly VersionContentTooLarge: "version_content_too_large";
  readonly VersionKindUnsupported: "version_kind_unsupported";
  readonly VersionNotFound: "version_not_found";
  readonly VersionRecordFailed: "version_record_failed";
  readonly VersionsNotConfigured: "versions_not_configured";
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
// Wave 4: model catalogue and trace authoring.
// ---------------------------------------------------------------------------

export interface IModelEntry extends IEntry {
  readonly provider?: string;
  readonly address?: string;
  readonly capabilities?: Readonly<Record<string, unknown>>;
}

export interface IProvenanceRecord {
  readonly registry: string;
  readonly id: string;
  readonly plugin: string | null;
  readonly module?: string;
  readonly bundle?: string;
  readonly swaps?: number;
  readonly version?: string;
  readonly kind: string;
  readonly turnId?: string;
  readonly ref?: string;
  readonly n: number;
  readonly boot: string;
  readonly at: string;
}

export interface IProvenanceService {
  of(registry: string, id: string): IProvenanceRecord;
  record(subject: { readonly kind: string; readonly registry: string; readonly id: string; readonly turnId?: string; readonly ref?: string }): IProvenanceRecord;
}

export declare const ModelCatalogueErrorCode: {
  readonly Invalid: "model_invalid";
  readonly NotConfigured: "models_not_configured";
};
export type ModelCatalogueErrorCode = (typeof ModelCatalogueErrorCode)[keyof typeof ModelCatalogueErrorCode];

export interface AiModelSettings {
  readonly [key: string]: unknown;
}
export interface AiLab {
  readonly id: string;
  readonly name: string;
}
export interface AiLabModel {
  readonly id: string;
  readonly name: string;
  readonly settings: AiModelSettings;
  readonly labId: string;
  readonly description?: string;
  readonly expiresOn?: string;
  readonly knowledgeCutoff?: string;
  readonly tokenizer?: string;
  readonly instructType?: string;
  readonly isModerated?: boolean;
  readonly pricing?: AiPricing;
}
export interface AiProvider {
  readonly id: string;
  readonly protocol: string;
  readonly connection: Readonly<Record<string, unknown>>;
  readonly credentialRef?: string;
  readonly modelSource: "catalogued" | "discovered";
  readonly modelDefaults: AiModelSettings;
  readonly enabled: boolean;
}
export interface AiProviderModel {
  readonly id: string;
  readonly name?: string;
  readonly settings: AiModelSettings;
  readonly providerId: string;
  readonly labModelId?: string;
  readonly enabled: boolean;
  readonly maxPromptTokens?: number;
  readonly quantization?: string;
  readonly serviceTier?: string;
  readonly supportsImplicitCaching?: boolean;
  readonly discount?: number;
  readonly providerName?: string;
  readonly tag?: string;
  readonly key?: string;
  readonly pricing?: AiPricing;
}
export interface AiPricingOverride {
  readonly minPromptTokens?: number;
  readonly utcStart?: number;
  readonly utcEnd?: number;
  readonly utcDays?: readonly string[];
  readonly prompt?: string;
  readonly completion?: string;
  readonly audio?: string;
  readonly inputAudioCache?: string;
  readonly inputCacheRead?: string;
  readonly inputCacheWrite?: string;
  readonly inputCacheWrite1h?: string;
}
export interface AiPricing {
  readonly prompt?: string;
  readonly completion?: string;
  readonly request?: string;
  readonly image?: string;
  readonly imageToken?: string;
  readonly imageOutput?: string;
  readonly audio?: string;
  readonly audioOutput?: string;
  readonly inputAudioCache?: string;
  readonly inputCacheRead?: string;
  readonly inputCacheWrite?: string;
  readonly inputCacheWrite1h?: string;
  readonly internalReasoning?: string;
  readonly webSearch?: string;
  readonly overrides: readonly AiPricingOverride[];
  readonly discount?: number;
}
export interface ModelFilePaths {
  readonly labs: string | null;
  readonly providers: string | null;
  readonly user?: string | null;
}
export type FlatRow = Record<string, unknown>;
export interface FlatCatalogue {
  readonly labs: readonly FlatRow[];
  readonly models: readonly FlatRow[];
  readonly providers: readonly FlatRow[];
  readonly links: readonly FlatRow[];
}
export type FlatList = keyof FlatCatalogue;
export type PatchedFields = Readonly<Record<FlatList, ReadonlyMap<string, ReadonlySet<string>>>>;
export type HiddenIds = Readonly<Record<FlatList, readonly string[]>>;
export interface MergedLayer {
  readonly catalogue: FlatCatalogue;
  readonly patched: PatchedFields;
  readonly hidden: HiddenIds;
  readonly orphans: readonly string[];
}
export interface UserFields {
  readonly model?: ReadonlySet<string>;
  readonly provider?: ReadonlySet<string>;
  readonly link?: ReadonlySet<string>;
}
export type CatalogueLayer = "model" | "provider_default" | "link" | "user";
export interface AiResolvedModel {
  readonly provider: AiProvider;
  readonly model: AiProviderModel;
  readonly capabilities: Readonly<Record<string, unknown>>;
  readonly defaults: Readonly<Record<string, unknown>>;
  readonly expiresOn?: string;
  readonly deprecated: boolean;
  readonly pricing?: AiPricing;
  readonly discount?: number;
  readonly sources?: Record<string, CatalogueLayer>;
}
export interface ModelFiles {
  readonly labsPath: string | null;
  readonly providersPath: string | null;
  readonly userPath: string | null;
  readonly labs: readonly AiLab[];
  readonly labModels: readonly AiLabModel[];
  readonly providers: readonly AiProvider[];
  readonly providerModels: readonly AiProviderModel[];
  readonly warnings: readonly string[];
  readonly patched: PatchedFields;
  readonly hidden: HiddenIds;
  readonly orphans: readonly string[];
}
export declare const FLAT_LISTS: readonly FlatList[];
export declare const MODEL_LABS_FILE: "model_labs.yaml";
export declare const MODEL_PROVIDERS_FILE: "model_providers.yaml";
export declare function modelFilePaths(environ?: Readonly<Record<string, string | undefined>>): { readonly labs: string | null; readonly providers: string | null; readonly user: string | null };
export declare function readModelFiles(paths: ModelFilePaths): ModelFiles;
export declare function withLocalSpeech(files: ModelFiles): ModelFiles;
export declare function parseModelFiles(labs: { readonly text: string; readonly source: string }, providers: { readonly text: string; readonly source: string }, user?: { readonly text: string; readonly source: string }): ModelFiles;
export declare function enabledProviderModels(files: Pick<ModelFiles, "providers" | "providerModels">): AiProviderModel[];
export declare function mergeUserLayer(shipped: FlatCatalogue, user: Record<FlatList, readonly FlatRow[]>, source: string): MergedLayer;
export declare function normalise(labs: unknown, providers: unknown): FlatCatalogue;
export declare function userRowsOf(raw: unknown, source: string): Record<FlatList, readonly FlatRow[]>;
export declare function resolve(provider: AiProvider, providerModel: AiProviderModel, labModel?: AiLabModel | null, now?: Date, userFields?: UserFields): AiResolvedModel;
export declare function mergePricing(card: AiPricing | undefined, offering: AiPricing | undefined): AiPricing | undefined;
export declare function strictCapabilities(settings: AiModelSettings): Readonly<Record<string, unknown>>;
export declare function providerModelAddress(model: AiProviderModel): string;
export declare const BEDROCK_CONVERSE: string;
export declare const OLLAMA: string;

export interface SessionMessageUsage {
  readonly messageId: string;
  readonly purpose: string;
  readonly step: number;
  readonly costUsd: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly promptDigest: string | null;
  readonly [key: string]: unknown;
}
export interface SessionMessageContext {
  readonly messageId: string;
  readonly promptDigest: string | null;
  readonly [key: string]: unknown;
}
export interface Session {
  readonly id: string;
  readonly parentSessionId: string | null;
  readonly parentTurnId: string | null;
  readonly parentCallId: string | null;
  readonly agentRef: string;
  readonly sessionType: string;
  readonly activeTimelineId: string | null;
  readonly createdAt: Date | null;
  readonly title: string | null;
  readonly ownerId: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly [key: string]: unknown;
}
export interface SessionTurn {
  readonly id: string;
  readonly startedAt: Date | null;
  readonly endedAt: Date | null;
  readonly state: string;
  readonly stepsCount: number;
  readonly toolCallsCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly durationMs: number;
  readonly costUsd: string | null;
  readonly claimedBy: string | null;
  readonly model: string | null;
  readonly harness: string | null;
  readonly [key: string]: unknown;
}
export type TurnSeparator =
  | { readonly kind: "settings_changed"; readonly model: { readonly from: string | null; readonly to: string | null } | null; readonly reasoning: { readonly from: string | null; readonly to: string | null } | null; readonly harness: { readonly from: string | null; readonly to: string | null } | null }
  | { readonly kind: "day_gap"; readonly fromDay: string; readonly toDay: string; readonly days: number }
  | { readonly kind: "branched"; readonly sessionId: string; readonly timelineId: string; readonly messageId: string }
  | { readonly kind: "folder_added"; readonly path: string; readonly branch: string | null }
  | { readonly kind: "branch_changed"; readonly path: string; readonly from: string | null; readonly to: string | null }
  | { readonly kind: "compacted"; readonly summaryId: string | null; readonly summaryMessageId: string | null; readonly revision: number | null; readonly turnsCovered: number; readonly tokensBefore: number | null; readonly tokensAfter: number | null; readonly trigger: "tokens" | "manual"; readonly placement: "before" | "during" | "after" };

export type AiExtension = {
  readonly kind: "extension";
  readonly type: string;
};
export type TraceContent = AiExtension | { readonly kind: "text" | "reasoning" | "tool_use" | "tool_result" | "file" | "embedding" | "cache_point" };
export interface AiMessage {
  readonly id: string | null;
  readonly content: readonly TraceContent[];
}

export type SessionMessage = {
  readonly turnId: string;
  readonly id: string;
  readonly message: AiMessage;
};
export type SessionMemory = {
  readonly id: string;
  readonly sourceTurnId: string;
  readonly kind: string;
  readonly statement: string;
};
export type SessionJob = {
  readonly id: string;
  readonly turnId: string;
  readonly callId: string;
  readonly tool: string;
  readonly state: string;
  readonly output: string | null;
  readonly error: string | null;
  readonly childSessionId: string | null;
  readonly startedAt: Date;
  readonly finishedAt: Date | null;
  readonly delivery: unknown;
  readonly deliveredTurnId: string | null;
};
export type SessionApprovalAsk = {
  readonly id: string;
  readonly askId: string;
  readonly rootSessionId: string;
  readonly raisedSessionId: string;
  readonly raisedTurnId: string;
  readonly path: readonly string[];
  readonly tool: string;
  readonly toolInput: Readonly<Record<string, unknown>>;
  readonly state: string;
  readonly answeredBy: string | null;
  readonly createdAt: Date;
  readonly answeredAt: Date | null;
};
export interface ISessionMessageRepository {
  ofTurns(turnIds: readonly string[]): Promise<readonly SessionMessage[]>;
}
export interface ISessionMemoryRepository {
  ofSession(sessionId: string): Promise<readonly SessionMemory[]>;
}
export interface ISessionUsageRepository {
  callsOfTurns(turnIds: readonly string[]): Promise<readonly SessionMessageUsage[]>;
  contextsOfTurns(turnIds: readonly string[]): Promise<readonly SessionMessageContext[]>;
}
export interface ISessionTurnRepository {
  onTimeline(timelineId: string): Promise<readonly SessionTurn[]>;
}
export interface ISessionJobRepository {
  listBySession(sessionId: string): Promise<readonly SessionJob[]>;
}
export interface ISessionRepository {
  childrenOf(parentSessionId: string): Promise<readonly Session[]>;
}
export interface ISessionApprovalAskRepository {
  ofRoot(rootSessionId: string): Promise<readonly SessionApprovalAsk[]>;
}
export interface ISessionTraceUnitOfWork extends ISessionUnitOfWork {
  readonly messages: ISessionMessageRepository;
  readonly memories: ISessionMemoryRepository;
  readonly usage: ISessionUsageRepository;
  readonly turns: ISessionTurnRepository;
  readonly jobs: ISessionJobRepository;
  readonly sessions: ISessionRepository;
  readonly approvalAsks: ISessionApprovalAskRepository;
}
export declare const SessionEventKind: {
  readonly SessionCreated: "session.created";
  readonly SessionStateChanged: "session.state_changed";
  readonly RequestQueued: "request.queued";
  readonly RequestApplied: "request.applied";
  readonly RequestEditStarted: "request.edit_started";
  readonly RequestEditEnded: "request.edit_ended";
  readonly RequestPromoted: "request.promoted";
  readonly RequestUpdated: "request.updated";
  readonly TurnAppended: "turn.appended";
  readonly TurnClaimed: "turn.claimed";
  readonly TurnPrepared: "turn.prepared";
  readonly TurnSeparator: "turn.separator";
  readonly SkillLoaded: "skill.loaded";
  readonly TurnPersisted: "turn.persisted";
};
export type SessionEventKind = (typeof SessionEventKind)[keyof typeof SessionEventKind];
export declare function describeSeparator(separator: TurnSeparator): string;
export type StreamTurnTraceInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  readonly attempt?: number | null;
  readonly includeDeltas?: boolean;
  readonly detail?: "summary" | "full";
};
export type TraceLine = {
  readonly v?: number;
  readonly c?: string;
  readonly e: Record<string, unknown>;
};
export declare function streamTurnTrace(env: SessionEnv, input: StreamTurnTraceInput): AsyncGenerator<TraceLine, void, undefined>;
export declare function loadSession(env: SessionEnv, sessionId: string, caller: AiCaller): Promise<Session>;
export declare function cacheHitRate(usage: { readonly inputTokens: number; readonly cacheReadTokens: number; readonly cacheWriteTokens: number }): number;
export declare function sumUsd(values: readonly string[]): string;
export declare function aiMessageExtensions<T extends AiExtension>(message: AiMessage, definition: { readonly is: (part: TraceContent) => part is T }): readonly T[];

export declare const AiAgentEventKind: {
  readonly RequestReceived: "request.received";
  readonly RequestRefused: "request.refused";
  readonly TurnStarted: "turn.started";
  readonly TurnEnded: "turn.ended";
  readonly TurnSuspended: "turn.suspended";
  readonly TurnResumed: "turn.resumed";
  readonly ContextBuilding: "context.building";
  readonly ContextBuilt: "context.built";
  readonly SkillToolsChecked: "skill.tools_checked";
  readonly ModelRequested: "model.requested";
  readonly RuntimeUpdated: "runtime.updated";
  readonly ModelDelta: "model.delta";
  readonly ModelGenerated: "model.generated";
  readonly ModelRetrying: "model.retrying";
  readonly ModelFailed: "model.failed";
  readonly ModelCacheMissSuspected: "model.cache_miss_suspected";
  readonly MessageAppended: "message.appended";
  readonly ToolCallsRequested: "tool.calls_requested";
  readonly ToolApprovalRequested: "tool.approval_requested";
  readonly ToolApprovalAccepted: "tool.approval_accepted";
  readonly ToolApprovalDenied: "tool.approval_denied";
  readonly AskRequested: "ask.requested";
  readonly AskAnswered: "ask.answered";
  readonly AskDeclined: "ask.declined";
  readonly AskExpired: "ask.expired";
  readonly PermissionRequested: "permission.requested";
  readonly PermissionApproved: "permission.approved";
  readonly PermissionDenied: "permission.denied";
  readonly ToolStarted: "tool.started";
  readonly ToolRepairRequested: "tool.repair_requested";
  readonly ToolRepaired: "tool.repaired";
  readonly ToolResult: "tool.result";
  readonly ToolRedacted: "tool.redacted";
  readonly ToolMockApplied: "tool.mock_applied";
  readonly GraphEntered: "graph.entered";
  readonly GraphExited: "graph.exited";
  readonly GraphRouted: "graph.routed";
  readonly GraphBudgetChecked: "graph.budget_checked";
  readonly OperationStarted: "operation.started";
  readonly OperationCompleted: "operation.completed";
  readonly OperationFailed: "operation.failed";
  readonly OperationSkipped: "operation.skipped";
  readonly ControlAccepted: "control.accepted";
  readonly ControlApplied: "control.applied";
  readonly ControlRejected: "control.rejected";
  readonly JobStarted: "job.started";
  readonly JobSettled: "job.settled";
  readonly HookStarted: "hook.started";
  readonly HookCompleted: "hook.completed";
  readonly HookFailed: "hook.failed";
};
export type AiAgentEventKind = (typeof AiAgentEventKind)[keyof typeof AiAgentEventKind];
export type AiRecalledFact = {
  readonly id: string;
  readonly kind: string;
  readonly statement: string;
};
export type AiMemoryRecalled = AiExtension & {
  readonly type: "memory_recalled";
  readonly node: string;
  readonly facts: readonly AiRecalledFact[];
  readonly dropped: readonly string[];
  readonly judged: boolean;
  readonly address: string | null;
  readonly tokens: number;
};
export type AiContextCompacted = AiExtension & {
  readonly type: "context_compacted";
  readonly node: string;
  readonly activeSummaryId: string | null;
  readonly covers: readonly string[];
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly shrunkToolUseIds: readonly string[];
  readonly dedupedSkills: boolean;
  readonly address?: string;
};
export declare const AiMemoryRecalledExtension: {
  readonly type: "memory_recalled";
  readonly schema: IZodParse<AiMemoryRecalled>;
  readonly is: (part: TraceContent) => part is AiMemoryRecalled;
};
export declare const AiContextCompactedExtension: {
  readonly type: "context_compacted";
  readonly schema: IZodParse<AiContextCompacted>;
  readonly is: (part: TraceContent) => part is AiContextCompacted;
};

// ---------------------------------------------------------------------------
// Harnesses: bindings, capabilities, probes, dialects and the ACP runtime.
// ---------------------------------------------------------------------------

export interface IHarnessEntry<THarness = unknown> extends IEntry {
  readonly capabilities?: Readonly<Record<string, unknown>>;
  factory(options?: Readonly<Record<string, unknown>>): THarness | null | Promise<THarness | null>;
}

export declare const HarnessId: {
  readonly ClaudeCode: "claude_code";
  readonly Codex: "codex";
  readonly Grok: "grok";
  readonly Antigravity: "antigravity";
};
export type HarnessId = (typeof HarnessId)[keyof typeof HarnessId];

export declare const HarnessAvailability: {
  readonly Missing: "missing";
  readonly Outdated: "outdated";
  readonly SignedOut: "signed_out";
  readonly Ready: "ready";
  readonly UnsupportedVersion: "unsupported_version";
};
export type HarnessAvailability = (typeof HarnessAvailability)[keyof typeof HarnessAvailability];

export type HarnessAvailabilityState =
  | { readonly kind: "unprobed"; readonly probeId: number }
  | { readonly kind: "missing"; readonly probeId: number; readonly installHint: string }
  | { readonly kind: "outdated"; readonly probeId: number; readonly found: string; readonly minimum: string }
  | { readonly kind: "unsupported_version"; readonly probeId: number; readonly found: string; readonly recorded: string }
  | { readonly kind: "signed_out"; readonly probeId: number; readonly version: string }
  | { readonly kind: "ready"; readonly probeId: number; readonly version: string };

export type SecretResolver = (ref: string) => Promise<string>;
export declare const envSecretResolver: SecretResolver;

export type AiHarnessCapabilities = {
  readonly graph: boolean;
  readonly graphEvents: boolean;
  readonly approvals: "hold" | "none";
  readonly suspend: boolean;
  readonly needs: ReadonlySet<string>;
};
export declare function aiHarnessCapabilities(fields?: Partial<AiHarnessCapabilities>): AiHarnessCapabilities;

export type AiBudgetDimension = "steps" | "tokens" | "cost" | "seconds";
export type AiHarnessOutcome = "completed" | "exhausted" | "failed" | "canceled";
export type AiCallError = {
  readonly kind: "transport" | "throttle" | "request" | "content_filter" | "canceled";
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly partial: unknown | null;
  readonly status?: number;
  readonly errorType?: string;
};

export interface AiAgentContext {
  readonly system: unknown | null;
  readonly messages: readonly unknown[];
  readonly tools: readonly unknown[];
  readonly settings: unknown;
  readonly conversationId: string | null;
  readonly skills: readonly unknown[];
  readonly availableSummaries: readonly unknown[];
  readonly turn: unknown;
  readonly budget: unknown;
}

export interface IAiHarnessServices {
  readonly generator: unknown;
  readonly tools: unknown | null;
  readonly toolset: unknown;
  readonly approver: unknown | null;
  readonly askTimeout: number | null;
  readonly approvalTimeout: number | null;
  readonly ids: unknown;
  readonly caller: unknown | null;
  readonly autoApprove: unknown | null;
  readonly permissions: unknown | null;
  readonly cancellation: { readonly requested: string | null; wait(): Promise<string> };
  readonly clock: IClockService;
}

export type AiHarnessEnd = {
  readonly signal: "harness_end";
  readonly status: AiHarnessOutcome;
  readonly error: AiCallError | null;
  readonly reason: string | null;
  readonly exhaustedBy: AiBudgetDimension | null;
  readonly cause: unknown | null;
};

export type AiHarnessSignal =
  | { readonly signal: "model_started"; readonly messageId: string; readonly address: string }
  | { readonly signal: "model_delta"; readonly messageId: string; readonly delta: unknown }
  | { readonly signal: "model_finished"; readonly generation: unknown; readonly context: unknown | null }
  | { readonly signal: "model_failure"; readonly error: AiCallError }
  | { readonly signal: "approval_asked"; readonly ask: unknown; readonly deadline: Date | null; readonly toolUseId: string | null }
  | { readonly signal: "approval_decided"; readonly ask: unknown; readonly approved: boolean; readonly by: string; readonly reason: string; readonly duration: unknown; readonly toolUseId: string | null; readonly automatic: boolean }
  | { readonly signal: "question_asked"; readonly toolUseId: string; readonly ask: unknown; readonly deadline: Date | null }
  | { readonly signal: "question_answered"; readonly toolUseId: string; readonly ask: unknown; readonly answer: unknown }
  | { readonly signal: "question_expired"; readonly toolUseId: string; readonly ask: unknown; readonly seconds: number }
  | { readonly signal: "tool_started"; readonly toolUseId: string }
  | { readonly signal: "tool_ended"; readonly toolUseId: string; readonly outcome: unknown }
  | { readonly signal: "session_titled"; readonly title: string }
  | { readonly signal: "harness_reported"; readonly sessionId: string | null; readonly version: string | null; readonly models: readonly string[]; readonly route: string | null; readonly turns: number | null; readonly costUsd: number | null }
  | AiHarnessEnd;

export interface IAiHarness {
  readonly name: string;
  readonly capabilities: AiHarnessCapabilities;
  textSettings?(model: string, values: Readonly<Record<string, unknown>>): Promise<unknown>;
  run(context: AiAgentContext, step: unknown, options: { readonly closer: unknown }): Promise<unknown>;
}

export type AiHarnessFactory = (options: Readonly<Record<string, unknown>>) => IAiHarness | null;
export type AiHarnessEntry = {
  readonly name: string;
  readonly description: string;
  readonly capabilities: AiHarnessCapabilities;
  readonly build: AiHarnessFactory;
};
export declare class AiHarnessRegistry {
  constructor(...entries: readonly AiHarnessEntry[]);
  static default(): AiHarnessRegistry;
  register(entry: AiHarnessEntry): this;
  get(name: string): AiHarnessEntry | null;
  names(): string[];
  has(name: string): boolean;
  build(name: string, options?: Readonly<Record<string, unknown>>): IAiHarness | null;
}

export declare function failedEnd(code: string, message: string): AiHarnessEnd;

export declare const CLAUDE_CODE_CAPABILITIES: AiHarnessCapabilities;
export declare const CLI_CAPABILITIES: AiHarnessCapabilities;
export declare const CODEX_CAPABILITIES: AiHarnessCapabilities;
export declare const INTERNAL_HARNESS_NAME: string;
export declare const INTERNAL_HARNESS_CAPABILITIES: AiHarnessCapabilities;

export interface IAiCliBinding {
  readonly name: string;
  readonly executable: string;
  readonly recordedAgainst: readonly string[];
  readonly maxInputCharacters?: number;
  readonly imageInput?: "native" | "file";
  readonly versionArgv: readonly string[] | null;
  readonly versionEnv: Readonly<Record<string, string>>;
  readonly server: string;
  readonly callIdKey: string;
  readonly skillsBuiltin?: string | null;
}
export declare class ClaudeCodeBinding implements IAiCliBinding {
  readonly name: string;
  readonly executable: string;
  readonly recordedAgainst: readonly string[];
  readonly maxInputCharacters?: number;
  readonly imageInput: "native";
  readonly versionArgv: readonly string[] | null;
  readonly versionEnv: Readonly<Record<string, string>>;
  readonly server: string;
  readonly callIdKey: string;
  readonly skillsBuiltin: string;
  readonly codingTools: readonly string[];
  constructor(server?: string, streamInputTrust?: unknown);
}
export declare class CodexBinding implements IAiCliBinding {
  readonly name: string;
  readonly executable: string;
  readonly recordedAgainst: readonly string[];
  readonly maxInputCharacters: number;
  readonly imageInput: "native";
  readonly versionArgv: readonly string[] | null;
  readonly versionEnv: Readonly<Record<string, string>>;
  readonly server: string;
  readonly callIdKey: string;
  readonly skillsBuiltin?: string | null;
  readonly codingTools: readonly string[];
  constructor(server?: string);
}
export declare class PiBinding implements IAiCliBinding {
  readonly name: string;
  readonly executable: string;
  readonly recordedAgainst: readonly string[];
  readonly maxInputCharacters?: number;
  readonly imageInput: "file";
  readonly versionArgv: readonly string[] | null;
  readonly versionEnv: Readonly<Record<string, string>>;
  readonly server: string;
  readonly callIdKey: string;
  readonly skillsBuiltin?: string | null;
  readonly codingTools: readonly string[];
  constructor(server?: string);
}

export interface HarnessProbeOptions {
  readonly path?: string;
  readonly timeoutMs?: number;
  readonly resolve?: unknown;
  readonly spawn?: unknown;
}
export declare class HarnessProbe {
  constructor(options?: HarnessProbeOptions);
  state(id: HarnessId): HarnessAvailabilityState;
  probe(id: HarnessId, options?: HarnessProbeOptions): Promise<HarnessAvailabilityState>;
}

export declare const CodexModelRouteKind: {
  readonly Gateway: "gateway";
  readonly Account: "account";
};
export type CodexModelRouteKind = (typeof CodexModelRouteKind)[keyof typeof CodexModelRouteKind];
export type CodexModelRoute =
  | { readonly kind: "gateway"; readonly address: string | null }
  | { readonly kind: "account"; readonly modelId: string | null };
export declare const nativeCodexModelId: (value: unknown) => string | null;

export interface AcpInitializeParams {
  readonly protocolVersion: number;
  readonly clientCapabilities?: {
    readonly fs?: { readonly readTextFile?: boolean; readonly writeTextFile?: boolean };
    readonly terminal?: boolean;
    readonly auth?: { readonly terminal?: boolean };
  };
  readonly clientInfo?: { readonly name: string; readonly version: string; readonly title?: string | null };
}
export interface AcpInitializeResult {
  readonly protocolVersion: number;
  readonly agentCapabilities?: Readonly<Record<string, unknown>>;
  readonly agentInfo?: { readonly name: string; readonly version: string; readonly title?: string | null };
  readonly authMethods?: readonly { readonly id: string; readonly name: string; readonly description?: string | null; readonly type?: string }[];
}
export interface AcpDialect {
  readonly harness: HarnessId;
  readonly displayName: string;
  readonly executable: string;
  readonly argv: readonly string[];
  readonly authenticateMethodId: string | null;
  readonly apiKeyEnv: string | null;
  initializeParams(): AcpInitializeParams;
  env(source: Readonly<Record<string, string | undefined>>, apiKey?: string | null): Record<string, string>;
  versionGate(initialized: AcpInitializeResult): string | null;
}
export declare const ANTIGRAVITY_DIALECT: AcpDialect;
export declare const GROK_DIALECT: AcpDialect;
export declare function antigravityDialect(geminiDir?: string | null): AcpDialect;
export type AntigravityRuntime = { readonly command: readonly string[] | null; readonly env: Readonly<Record<string, string>> };
export declare function antigravityRuntime(): AntigravityRuntime;
export type CodexRuntime = { readonly command: readonly string[] | null; readonly env: Readonly<Record<string, string>> };
export declare function codexRuntime(): CodexRuntime;
export type AcpHarnessOptions = {
  readonly dialect: AcpDialect;
  readonly cwd: string;
  readonly command?: readonly string[] | null;
  readonly env?: Readonly<Record<string, string>> | null;
  readonly apiKey?: string | null;
  readonly processEnv?: Readonly<Record<string, string | undefined>>;
  readonly options?: Readonly<Record<string, unknown>> | null;
  readonly cancelTimeoutMs?: number;
  readonly model?: string | null;
  readonly nativeModel?: boolean;
  readonly clientFactory?: (options: unknown) => unknown;
};
export declare class AcpHarness implements IAiHarness {
  readonly name: string;
  readonly capabilities: AiHarnessCapabilities;
  constructor(options: AcpHarnessOptions);
  signals(context: AiAgentContext, step: IAiHarnessServices): AsyncGenerator<AiHarnessSignal, void, undefined>;
  stop(): void;
  held(): number;
  run(context: AiAgentContext, step: unknown, options: { readonly closer: unknown }): Promise<unknown>;
}
export type AiHarnessProfile = {
  readonly name: string;
  readonly harness: string;
  readonly model: string;
};
export type CliHarnessOptions = {
  readonly cwd: string;
  readonly command?: readonly string[] | null;
  readonly env?: Readonly<Record<string, string>> | null;
  readonly options?: Readonly<Record<string, unknown>> | null;
  readonly deadline?: number | null;
  readonly profile?: AiHarnessProfile | null;
  readonly model?: string | null;
  readonly stateDir?: string | null;
  readonly preflight?: (() => Promise<{ readonly code: string; readonly message: string } | null>) | null;
};
export declare class CliHarness implements IAiHarness {
  readonly name: string;
  readonly capabilities: AiHarnessCapabilities;
  constructor(binding: IAiCliBinding, options: CliHarnessOptions);
  signals(context: AiAgentContext, step: IAiHarnessServices): AsyncGenerator<AiHarnessSignal, void, undefined>;
  run(context: AiAgentContext, step: unknown, options: { readonly closer: unknown }): Promise<unknown>;
}
export declare class CodexAppServerHarness extends CliHarness {
  readonly capabilities: AiHarnessCapabilities;
  constructor(config: CliHarnessOptions, binding?: CodexBinding);
}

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
