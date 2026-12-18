/**
 * The entry shapes of the registries. Deliberately minimal and generic: a plugin contributes `{ version?, factory/handlers }`
 * and the consumer of the registry knows what to do with it. Concrete types come from `src/` (core, agent, tools, skills);
 * the kernel does not import them, so its package has no dependency on application code and bundles stand alone.
 */

/** What every registry entry may carry. The id is the key it was registered under, not a field. */
export interface IEntry {
  readonly version?: string;
  readonly description?: string;
}

/** A model in the catalogue (`packages/core/src/models`): its address and what it can do, as plain data. */
export interface IModelEntry extends IEntry {
  /** The provider (a key of the `providers` registry) that serves this model. */
  readonly provider?: string;
  /** The provider's own address for the model (for Bedrock, the model id or inference profile). */
  readonly address?: string;
  /** Capabilities as plain data, validated by the consumer against `AiModelCapabilitiesSchema`. */
  readonly capabilities?: Readonly<Record<string, unknown>>;
}

/** A model provider (Bedrock, Ollama, ...): builds a client for a model of its own. */
export interface IProviderEntry<TClient = unknown> extends IEntry {
  factory(options?: Readonly<Record<string, unknown>>): TClient | Promise<TClient>;
}

/** An agent harness (agent-harness, claude-code, pi), as the factories of `packages/agent/src/harness/Registry.ts`. */
export interface IHarnessEntry<THarness = unknown> extends IEntry {
  readonly capabilities?: Readonly<Record<string, unknown>>;
  /** Returns the harness, or null when its prerequisites (a CLI on the path) are missing. */
  factory(options?: Readonly<Record<string, unknown>>): THarness | null | Promise<THarness | null>;
}

/**
 * What a project type found in a folder. `kind` is a repo kind (`git`, `folder`; `ProjectRepoKind` in `@agent-harness/core`), kept a
 * plain string here because the kernel does not import application code. `detected` is plain data the type learned (a branch, a remote).
 */
export interface IProjectTypeMatch {
  readonly kind: string;
  readonly detected?: Readonly<Record<string, unknown>>;
}

/** A project type: tells whether a folder is of its kind (a git repository, a plain folder). */
export interface IProjectTypeEntry extends IEntry {
  /** Lower runs first, default 100: a specific type (git) before the fallback (folder, 1000). Ties run in registration order. */
  readonly priority?: number;
  /** The match for the folder, or null when it is not of this kind. */
  detect(path: string): IProjectTypeMatch | null | Promise<IProjectTypeMatch | null>;
}

/** What a tool handler receives, as `AiToolContext` in `packages/agent/src/tools/Local.ts`. */
export interface IToolCall {
  readonly signal: AbortSignal;
  /**
   * What the loop adds to a call beyond its input (the job host, the runner of a sub-agent session, the caller): live objects,
   * never data. A handler that forwards the call to a runtime passes them on.
   */
  readonly extras?: Readonly<Record<string, unknown>>;
}

/** A tool (`AiToolDeclaration` in `packages/agent/src/tools/Local.ts`): a JSON schema, a read or write class, a handler. */
export interface IToolEntry extends IEntry {
  readonly access?: "read" | "write";
  /** `call`: a person is asked before every call, for that call only, even for a read (the script runner tool). Left out: what the access implies. */
  readonly approval?: "call";
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  /** The JSON Schema of the structured result, when the tool declares one (an MCP server may); left out: it returns text. */
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  /**
   * The folder this tool works in for a conversation (a session's id without dashes), when it works in one: the file tools do. The
   * host tells the model that folder when such a tool is enabled, and shows it to the session's owner. Must not create the folder.
   */
  readonly workspace?: (where: { readonly conversationId: string | null }) => string;
  /** The folders a person gave this tool besides its working folder (absolute paths, and `ask` or `full` access), now; the host tells the model them. Given a conversation, they include that session's own (a bound project's repos). */
  readonly folders?: (where?: { readonly conversationId: string | null }) => readonly { readonly path: string; readonly access: "ask" | "full" }[];
  /** The shell this tool runs commands in, in words (`PowerShell 7 on Windows`), when it is a shell: the host tells the model the real shell and the OS. */
  readonly shell?: string;
  /** Whether a call with this input needs no asking though the tool normally asks: a file tool whose path is in a folder given with full access, or a shell command that only reads. */
  readonly unasked?: (input: Readonly<Record<string, unknown>>, session?: { readonly allow: readonly string[]; readonly conversationId: string | null }) => boolean;
  handler(input: Record<string, unknown>, call: IToolCall): unknown;
}

/** A skill (`AiSkill` in `packages/agent/src/skills/Skill.ts`): rendered prose, with optional inputs. */
export interface ISkillEntry extends IEntry {
  readonly inputs?: Readonly<Record<string, string>>;
  render(inputs?: Readonly<Record<string, string>>): string;
  /** The body for one invocation, with its arguments substituted (`aiSkillInvoke`): what a mention, a `/name` and the `skills` tool give. */
  invoke?(invocation: { readonly arguments?: string; readonly sessionId?: string; readonly appendArguments?: boolean }): string;
  /** `false`: only the model calls it; a person's `$name` and `/name` do not reach it. */
  readonly userInvocable?: boolean;
  /** `allowed-tools` of its front matter: recorded and listed; the permission settings decide (they only narrow, never widen). */
  readonly allowedTools?: readonly string[];
}

/** What an agent names that the host must have: skills (a name, maybe pinned to a hash), MCP server names and tool names. */
export interface IAgentRequires {
  readonly skills: readonly { readonly name: string; readonly hash?: string }[];
  readonly mcp: readonly string[];
  readonly tools: readonly string[];
}

/**
 * An agent of the catalogue (`AgentDefinition` in `packages/core/src/agents`, docs/AGENTS.md), as plain data: the kernel does not import core. The registry id is
 * the slug (`code-reviewer`), or `<bundle>:<slug>` for a bundle's agent. `version` is the revision.
 */
export interface IAgentEntry extends IEntry {
  /** The normalised definition, as the file spells it (camelCase keys). */
  readonly definition: Readonly<Record<string, unknown>>;
  /** The sha256 of the normalised definition, 12 characters. */
  readonly revision: string;
  /** `shipped`, `user`, `project` or `bundle:<name>`. */
  readonly origin: string;
  /** Only an agent of the user's or a project's folder can be edited or removed. */
  readonly canEdit: boolean;
  /** The file it was read from (never sent to a client). */
  readonly path: string;
  readonly requires: IAgentRequires;
  /** The text of the `instructionsFile` the definition names (read next to the agent file); absent when it names none or the file is not there. */
  readonly instructionsText?: string;
}

/** One input a prompt interpolates (`AiPromptParameter` in `packages/core/src/Prompt.ts`). */
export interface IPromptParameter {
  readonly name: string;
  readonly required: boolean;
  readonly description: string;
}

/**
 * A prompt (`AiPrompt` in `packages/core/src/Prompt.ts`) that replaces an operation's built-in text. The registry id is the
 * operation (`title`, `summarize`, `turn_summary` ...). The template uses `$name` placeholders, and `parameters` declares them.
 */
export interface IPromptEntry extends IEntry {
  readonly template: string;
  readonly parameters: readonly IPromptParameter[];
}

/** What a command is: a template that becomes the message, host code with no model call, or something the app does. */
export const CommandKind = { Prompt: "prompt", Action: "action", Client: "client" } as const;
export type CommandKind = (typeof CommandKind)[keyof typeof CommandKind];

/** What a command may change: nothing (`read`), the conversation or its settings (`write`), or the session itself (`admin`). */
export const CommandAccess = { Read: "read", Write: "write", Admin: "admin" } as const;
export type CommandAccess = (typeof CommandAccess)[keyof typeof CommandAccess];

/** What the caller must be allowed to do to the session (the access policy's `view`, `run`, `admin`): the host maps it. */
export const CommandRequires = { View: "view", Run: "run", Admin: "admin" } as const;
export type CommandRequires = (typeof CommandRequires)[keyof typeof CommandRequires];

/** Where a command came from, as the app shows it: the code of a built-in plugin, a file of the user's folder, a file of the session's working folder, another plugin. */
export const CommandOrigin = { Builtin: "builtin", User: "user", Workspace: "workspace", Plugin: "plugin" } as const;
export type CommandOrigin = (typeof CommandOrigin)[keyof typeof CommandOrigin];

/** The type of one argument of a command. `enum` takes its value from `choices`; `session` and `file` are ids the app can complete. */
export const CommandArgumentType = { String: "string", Number: "number", Boolean: "boolean", Enum: "enum", Session: "session", File: "file" } as const;
export type CommandArgumentType = (typeof CommandArgumentType)[keyof typeof CommandArgumentType];

/** One argument of a command, positional (in order) or named (`name=value`). */
export interface ICommandArgument {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
  readonly type: CommandArgumentType;
  /** The values an `enum` argument takes. */
  readonly choices?: readonly string[];
}

/** What a handler is given besides the arguments: live objects of the host, never data (the kernel does not know their types). */
export interface ICommandContext {
  /** The session the command runs in. */
  readonly sessionId: string;
  /** The caller (`AiCaller`): an action runs with these rights and no more. */
  readonly caller: unknown;
  /** The host's public methods (`IHost`): an action calls those and nothing else. */
  readonly host: unknown;
  readonly signal?: AbortSignal;
}

/** What an action command did: `ok` false is a refusal the person reads (not an error of the engine). */
export type ICommandOutcome =
  | { readonly ok: true; readonly message: string; readonly effects: readonly string[] }
  | { readonly ok: false; readonly message: string };

/** The values of the arguments after parsing: a string, number or boolean per name. */
export type CommandValues = Readonly<Record<string, string | number | boolean>>;

/**
 * A command (docs/COMMANDS.md): something a person starts by name, `/name`. Never called by the model unless it says so. The
 * registry id is its name (`rename`, `git:status`). `kind` decides which of `template`, `handler`, `clientAction` it has.
 */
export interface ICommandEntry extends IEntry {
  readonly kind: CommandKind;
  readonly description: string;
  readonly arguments?: readonly ICommandArgument[];
  /** The one-line form shown next to the name (`[title]`); left out: made from the arguments. */
  readonly argumentHint?: string;
  /** What the caller needs; left out: `view` for `read`, `run` for `write`, `admin` for `admin`. */
  readonly requires?: CommandRequires;
  readonly access: CommandAccess;
  /** The client asks "are you sure" first; the engine refuses the run until the request says `confirmed`. */
  readonly confirm?: boolean;
  /** Only `false` has a meaning: a command is never offered to the model. */
  readonly modelInvocable?: false;
  readonly origin?: CommandOrigin;
  /** A file that replaces a built-in of the same name (`override: true` in its front matter); the session shows a badge. */
  readonly override?: boolean;
  /** The name the person types, when it is not the registry id (an override is registered under another id). */
  readonly name?: string;
  /** The text of a `prompt` command: `$ARGUMENTS`, `$1` to `$9` and `$name` placeholders. */
  readonly template?: string;
  /** Makes the text of a `prompt` command itself (a skill's body, with its own placeholders); `template` is then only what is shown. */
  readonly expand?: (input: { readonly raw: string; readonly sessionId?: string }) => string;
  /** What an `action` command runs. */
  readonly handler?: (values: CommandValues, context: ICommandContext) => ICommandOutcome | Promise<ICommandOutcome>;
  /** What a `client` command asks of the app (`open_queue`): the app maps the id to what it does. */
  readonly clientAction?: string;
  /** The file it was read from, for a command that comes from one. */
  readonly file?: string;
  /** `model` of a command file's front matter: the model the person wants for it (recorded and shown; the turn's model is the session's). */
  readonly model?: string;
  /** `allowed-tools` of a command file's front matter: the tools it expects (recorded and shown; the session's tool settings decide). */
  readonly allowedTools?: readonly string[];
}

/** A command read from a session's working folder: not a registry entry (it lives as long as one request). */
export interface IWorkspaceCommand {
  readonly id: string;
  readonly entry: ICommandEntry;
}

/**
 * The `commandsWorkspace` seam: provided by a `commands-directory` row that sets `workspace: true`. It reads the command files of a
 * session's working folder (`<workspace>/.commands`), untrusted content the host only asks for when the session's settings turn it on.
 */
export interface ICommandsWorkspaceService {
  /** The commands in the working folder `workspace`, and the files it refused (named, with the reason). Reads the disk at each call. */
  read(workspace: string): { readonly commands: readonly IWorkspaceCommand[]; readonly refused: readonly string[] };
}

/** The `clock` seam (`IClock` in `packages/core/src/Clock.ts`). */
export interface IClockService {
  now(): Date;
  sleep(seconds: number): Promise<void>;
  /** The IANA zone a day is read in; left out: the host's own. */
  readonly timeZone?: string;
}

/**
 * The `embedding` seam: the one home of the embedding model. The kernel fixes the key and the model's name; the provider
 * (`plugin-seams`) narrows it to the full setting (dimensions, batch, judge) that the session side reads.
 */
export interface IEmbeddingService {
  /** The model address (`<provider>:<model>`), or null: no embedding, search by words, grep and glob only. */
  readonly model: string | null;
}

/**
 * The `access` seam: who may do what to a session. A policy is a function-valued object of the session side
 * (`IAccessPolicy` in `packages/sessions`), which the kernel does not import: the provider narrows `policy`.
 */
export interface IAccessService {
  readonly policy: object;
}

/** The `screen` seam: what hides free text (a person's PII) before it is stored. */
export interface IScreenService {
  readonly text: (text: string) => string;
}

/** The `traceStore` seam: where a turn's full event log goes (`TraceSettings` in `packages/sessions`, narrowed by the provider). */
export interface ITraceStoreService {
  readonly settings: object;
}

/** The `tenant` seam: the tenant of a deployment, for what names none (the search tools). A session keeps its own. */
/**
 * `ctx.data`: the plugin data service (`packages/plugin-data`, docs/PLUGIN_DATA.md). The kernel fixes only the key; the plugin
 * narrows the types (`dataOf(ctx)`). Not a booted seam key: the `data` row provides it. Absent: plugins have no durable collections.
 */
export interface IDataService {
  /** Declares a collection of the plugin `plugin` from its raw manifest and returns its handle. */
  collection(plugin: string, manifest: unknown): Promise<unknown>;
}

/** A read-only copy of a bus event handed to a plugin subscriber (a plain shape: the kernel does not import the event bus). */
export interface IPluginEventView {
  readonly seq: number;
  readonly id: string;
  readonly type: string;
  readonly source: string;
  readonly subject: string | null;
  readonly time: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/**
 * `ctx.events`: the host's event service for plugins. The host provides it; the kernel only types it and gates it
 * (`pluginEventsView`). It never hands out the bus. Absent: plugins cannot publish or subscribe.
 */
export interface IEventsService {
  /** Publishes `plugin.<plugin>.**` with source `plugin:<plugin>`; `within` is an open unit of work (publish after its commit). */
  publish(plugin: string, type: string, data: Record<string, unknown>, within?: object): Promise<void>;
  /** Delivers copies of events that match `topics`; returns the unsubscribe. */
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

/**
 * The `storage` seam: one provider at a time, swapped by changing which plugin is mounted. The kernel only fixes the key and
 * a label; the port itself (repositories, a unit of work) is the storage plugin's interface, which narrows this one by
 * augmenting `IStorageService`.
 */
export interface IStorageService {
  /** Which implementation this is (`mikro-libsql`, `mikro-sqlite`, `mikro-postgres`). */
  readonly kind: string;
}

/**
 * The `files` seam: where the bytes of attachments live. The port itself (`IFileStore` in `packages/sessions`) is the session
 * side's interface, which the kernel does not import: the provider (`plugin-seams`) narrows `store`.
 */
export interface IFilesService {
  /** Which adapter this is (`local`, `s3`, `memory`). */
  readonly kind: string;
  readonly store: object;
}

/**
 * The `extractors` seam: the extractors that turn an attached document into text units (`FileExtractors` in `packages/sessions`).
 * The kernel does not import that class: the provider (`plugin-seams`) narrows `registry`.
 */
export interface IExtractorsService {
  /** `default` (the extractors `plugin-extractors` ships) or `custom` (a registry the program built). */
  readonly kind: string;
  readonly registry: object;
}

/**
 * The `auth` seam: who is calling. The port (`IAuth` in `packages/sessions`) is the session side's interface, which the kernel
 * does not import: the provider (`plugin-auth`) narrows `auth`.
 */
export interface IAuthService {
  /** The authenticators in the order they are tried (`database`, `static`, `launch`, ...). */
  readonly authenticators: readonly string[];
  readonly auth: object;
}

/**
 * The `secrets` seam: how a secret reference (`secret:env:NAME`) is resolved. The port (`ISecretStore` in `packages/sessions`) is
 * the session side's interface; the provider (`plugin-secrets`) narrows `store`.
 */
export interface ISecretsService {
  /** The schemes the store resolves (`env`, `file`, `db`, ...). */
  readonly schemes: readonly string[];
  readonly store: object;
}

/** The file-backed kinds whose history is kept (`DocumentKind` of the protocol; the kernel names them as strings and imports nothing). */
export type IVersionKind = "agent" | "prompt" | "skill" | "mcp_server" | "ui_plugin" | "browser_profile" | "computer_profile";

/** What a version records: who, from where, and how it relates to other versions. */
export interface IVersionRecordOptions {
  readonly author?: string | null;
  readonly source: string;
  readonly note?: string | null;
  /** The version the caller read and edited from. */
  readonly parentVersion?: number | null;
  /** The old key after a slug rename. */
  readonly renamedFrom?: string | null;
  /** The version a restore copied. */
  readonly restoredFrom?: number | null;
}

/** The outcome of `record`: `version` is null when nothing was written (`changed` false: same content as the latest; or `history` says why not). */
export interface IVersionRecordResult {
  readonly version: number | null;
  readonly changed: boolean;
  readonly history?: "skipped_too_large";
}

/** What a restore hands the applier. */
export interface IVersionApplyContext {
  readonly author: string | null;
  readonly note: string | null;
  /** The version restored, the latest version and the hash recorded for it: the applier compares the live document's hash with `latestHash` and throws `version_conflict` on drift. */
  readonly restoredFrom: number;
  readonly latestVersion: number | null;
  readonly latestHash: string | null;
}

/**
 * Re-applies a recorded content through the kind's normal write path (validation, guards, approvals re-run). `content` is null to
 * re-apply a tombstone (a delete or a reset), which only an applier with `tombstones` is asked to do. It does not record: the
 * service records the new version (source `restore`) once `apply` returns.
 */
export interface IVersionApplier {
  readonly tombstones?: boolean;
  apply(key: string, content: Readonly<Record<string, unknown>> | null, ctx: IVersionApplyContext): Promise<void>;
}

/** What a kind registers (`versions.register`): its applier, how it scrubs secrets, and how it hashes. */
export interface IVersionRegistration {
  readonly applier: IVersionApplier;
  /** Replaces the default scrub (every text leaf through the shared secret scrub). */
  readonly scrub?: (content: Readonly<Record<string, unknown>>) => { readonly content: Record<string, unknown>; readonly redacted: boolean };
  /** The content hash of the fully inlined content; the default is the sha256 of its canonical JSON. */
  readonly hashOf?: (content: Readonly<Record<string, unknown>> | null) => string;
}

/**
 * The `versions` seam: the history of the file-backed documents. The host provides it (a no-op recorder when there is no database);
 * each plugin registers its kind at init, so restore finds the applier without a central table.
 */
export interface IVersionsService {
  record(kind: IVersionKind, key: string, content: Readonly<Record<string, unknown>> | null, options: IVersionRecordOptions): Promise<IVersionRecordResult>;
  register(kind: IVersionKind, registration: IVersionRegistration): void;
  /** Write version `version` of a document back through its kind's applier; the result is a new version. Absent when the host cannot restore. */
  restore?(kind: IVersionKind, key: string, version: number, options: { readonly author: string | null; readonly note: string | null }): Promise<IVersionRecordResult>;
}

/**
 * A contribution to the desktop app's UI (docs/specs/UI_SLOTS.md): one manifest entry for one slot, as data. The registry validates it
 * (`uiEntryProblems` of the protocol) when it is registered, so a plugin that registers a bad one fails to mount with the reasons. The id a
 * plugin registers under is local (`pin`); the registry stores it as `<plugin row id>/<id>`.
 */
export interface IUiEntry extends IEntry {
  /** The manifest entry: `slot`, `order`, `kind` and the fields of that kind (`packages/protocol/src/wire/Ui.ts`). */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** `user` for what a person or the agent put there (a user folder, an installed plugin), absent for what ships: safe mode serves only the latter. */
  readonly origin?: "user";
  /** The status of the installed plugin the entry belongs to (`preview` entries are served only to a caller that asks); absent means `active`. */
  readonly status?: "preview" | "active";
  /** Only for a `module` entry: the installed plugin and the files it loads (`hash` is the first 16 hex characters of the module file's sha256). It is served next to the entry. */
  readonly module?: { readonly plugin: string; readonly file: string; readonly css?: string; readonly hash: string };
}
