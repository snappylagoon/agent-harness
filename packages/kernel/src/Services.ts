import type { Context } from "@deepseek-ai/cordis";
import type { AiCaller } from "@agent-harness/core";

import type { IDelegatesEntry } from "./Delegates";

import type {
  IAccessService,
  IAgentEntry,
  IClockService,
  IDataService,
  IEventsService,
  ICommandEntry,
  ICommandsWorkspaceService,
  IEmbeddingService,
  IHarnessEntry,
  IProjectTypeEntry,
  IModelEntry,
  IPromptEntry,
  IProviderEntry,
  IScreenService,
  ISecretsService,
  ISkillEntry,
  IStorageService,
  ITenantService,
  IExtractorsService,
  IAuthService,
  IFilesService,
  IToolEntry,
  IUiEntry,
  IVersionsService,
  ITraceStoreService,
} from "./Entries";
import { UI_LIMITS, UI_SLOT_CARDINALITY, UI_SLOT_IDS, uiEntryProblems, uiUnknownSlotProblem } from "@agent-harness/protocol/wire";

import type { IHookLookups } from "./HookLookups";
import { Registry } from "./Registry";
import type { IRegistryChange } from "./Registry";

/** The registry services, by key. Booting mounts one plugin per class; plugins inject the key and `register`. */
export const REGISTRY_KEYS = ["models", "providers", "harnesses", "tools", "skills", "prompts", "commands", "ui", "agents", "projectTypes", "hooks", "turnTools", "delegates"] as const;
export type RegistryKey = (typeof REGISTRY_KEYS)[number];

/** The terminal state of a browser action as a plugin sees it: the phase and, once terminal, the receipt (its `kind` and plain fields). Structural: the plugin turns it into the model-facing text. */
export interface IBrowserReceipt {
  readonly kind: string;
  readonly [field: string]: unknown;
}
/** A browser action as the port returns it: ids and `state` only. Never a record, a controller identity or an `env`. */
export interface IBrowserActionView {
  readonly id: string;
  readonly pageId?: string;
  readonly state: { readonly phase: string; readonly receipt?: IBrowserReceipt };
}
/** A durable capture manifest: no private path, no controller identity. */
export interface IBrowserCaptureView {
  readonly id: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly mediaType: string;
}
/** What the plugin asks one browser action to be. The host sets the consent; the call has no consent field. */
export interface IBrowserCall {
  /** The tool call id (with the turn id it makes the request id, so a retry of the same call is the same request). */
  readonly callId: string;
  /** Who called the tool (the tool invocation gives it). */
  readonly caller: AiCaller;
  readonly pageId?: string;
  /** The abort signal of the tool call: an abort while the action is prepared rolls the prepare back. */
  readonly signal?: AbortSignal;
  /** The action, already checked by the plugin (`{ kind: "open", url }` and so on). */
  readonly action: { readonly kind: string; readonly [field: string]: unknown };
}
/** One turn's browser access: the controller is captured at `begin`. */
export interface IBrowserGeneration {
  /** Throws when the controller or the tenant is no longer the one captured at `begin`. */
  check(): void;
  /** The trusted access profiles of the session (never a model argument). Read once, at first use (the first `prepare` reads it too). */
  restriction(): Promise<{ readonly profiles: readonly object[] } | undefined>;
  /** Prepare one action in the journal and return its id. */
  prepare(call: IBrowserCall): Promise<string>;
  /** Wait for the action to end (32 s, or the abort signal) and return its terminal view. */
  await(actionId: string, signal: AbortSignal): Promise<IBrowserActionView>;
  /** One durable capture of this session. */
  capture(captureId: string, caller: AiCaller): Promise<IBrowserCaptureView>;
  /** Cancel every action this generation still has in flight (5 s each). */
  cancelAll(): Promise<void>;
}
/** The narrow browser port of the host (docs/PLUGIN_CAPABILITIES.md, the browser capability). */
export interface IBrowserAutomationPort {
  /** At once, no database wait. `unavailable` when the turn id is missing, no turn is active for the session or no native controller is bound. */
  begin(sessionId: string, turnId?: string): IBrowserGeneration | { readonly unavailable: true };
  /** Refuses an unknown secret placeholder. Does nothing when the host has no store. */
  checkSecrets(text: string): void;
  /** Replaces the secret values in a text with their placeholders. */
  redact(text: string): string;
}

/** One dictation utterance emitted by the host speech service (`partial`, `phrase`, or `final`). */
export interface IDictationUtterance {
  readonly kind: "partial" | "phrase" | "final";
  readonly text: string;
  readonly sessionId?: string;
  readonly run?: number;
}
/** The narrow dictation port of the host (`ctx.dictationPort`, gated by `PluginCapability.Dictation`). */
export interface IDictationPort {
  /** Subscribe to dictation utterances; the returned callback unsubscribes. */
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void;
  /** True when a dictation session is actively listening. */
  isListening(): boolean;
  /** Stop the active dictation session, if any. */
  stop(): Promise<void>;
}
/** Plugin-provided dictation service (`ctx.dictation`), injected by downstream plugins such as `computer-use-dictation`. */
export interface IDictationService {
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void;
  onStop(listener: (utterance: IDictationUtterance) => void): () => void;
  isStopUtterance(text: string): boolean;
  isListening(): boolean;
  stop(): Promise<void>;
}
/** Plugin-provided computer-use service (`ctx.computerUse`), injected by downstream plugins such as `computer-use-dictation`. */
export interface IComputerUseService {
  /** True when at least one computer-use turn generation is active. */
  isActive(): boolean;
  /** Session IDs that currently have an active computer-use generation. */
  activeSessions(): readonly string[];
  /** Cancel all in-flight computer actions across every active generation. */
  cancelAll(): Promise<void>;
}

/** Why the computer port is not available for a turn. */
export const ComputerUnavailableReason = { Os: "os", NoTurn: "no_turn", NoController: "no_controller", ElevatedHost: "elevated_host" } as const;
export type ComputerUnavailableReasonName = (typeof ComputerUnavailableReason)[keyof typeof ComputerUnavailableReason];

/** The terminal state of a computer action as a plugin sees it: the phase and, once terminal, the receipt (its `kind` and plain fields). Structural. */
export interface IComputerReceipt {
  readonly kind: string;
  readonly [field: string]: unknown;
}
/** A computer action as the port returns it: ids and `state` only. Never a record, a controller identity or an `env`. */
export interface IComputerActionView {
  readonly id: string;
  readonly targetId?: string;
  readonly state: { readonly phase: string; readonly receipt?: IComputerReceipt };
}
/** A durable capture manifest: no private path, no controller identity. */
export interface IComputerCaptureView {
  readonly id: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly mediaType: string;
}
/** What the plugin asks one computer action to be. The host sets the consent; the call has no consent field. */
export interface IComputerCall {
  /** The tool call id (with the turn id it makes the request id, so a retry of the same call is the same request). */
  readonly callId: string;
  /** Who called the tool (the tool invocation gives it). */
  readonly caller: AiCaller;
  /** The abort signal of the tool call: an abort while the action is prepared rolls the prepare back. */
  readonly signal?: AbortSignal;
  /** The target the action works on (every action but `apps` and `attach`). */
  readonly targetId?: string;
  /** The action, already checked by the plugin. */
  readonly action: { readonly kind: string; readonly [field: string]: unknown };
}
/** One turn's computer access: the controller is captured at `begin`. */
export interface IComputerGeneration {
  /** Throws when the controller or the tenant is no longer the one captured at `begin`. */
  check(): void;
  /** The trusted access profiles of the session (never a model argument). Read once, at first use. */
  restriction(): Promise<{ readonly profiles: readonly object[] } | undefined>;
  /** Prepare one action in the journal and return its id. */
  prepare(call: IComputerCall): Promise<string>;
  /** Wait for the action to end (or the abort signal) and return its terminal view. */
  await(actionId: string, signal: AbortSignal): Promise<IComputerActionView>;
  /** One durable capture of this session. */
  capture(captureId: string, caller: AiCaller): Promise<IComputerCaptureView>;
  /** The PNG bytes of one ready capture of this session, only when the person's consent for pixels is on for the grant of that capture. Fails closed: null when the consent is off, the capture is not ready, or the capture, session or grant is stale, expired or revoked. */
  pixels(captureId: string, caller: AiCaller): Promise<{ readonly mediaType: "image/png"; readonly data: Uint8Array } | null>;
  /** Cancel every action this generation still has in flight. */
  cancelAll(): Promise<void>;
}
/** The narrow computer port of the host (docs/PLUGIN_CAPABILITIES.md, the computer capability). */
export interface IComputerAutomationPort {
  /** At once, no database wait. `unavailable` (with a reason) when the turn id is missing, no turn is active, the OS is not supported, no controller is bound or the host is elevated. */
  begin(sessionId: string, turnId?: string): IComputerGeneration | { readonly unavailable: true; readonly reason: ComputerUnavailableReasonName };
  /** Like `begin`, but when the reason is `no_controller` it waits a bounded time for the app to bind its controller (it stops at once when `signal` aborts), then begins again. Absent on a port that never waits. */
  beginWhenBound?(sessionId: string, turnId: string | undefined, signal: AbortSignal): Promise<IComputerGeneration | { readonly unavailable: true; readonly reason: ComputerUnavailableReasonName }>;
  /** Refuses an unknown secret placeholder. Does nothing when the host has no store. */
  checkSecrets(text: string): void;
  /** Replaces the secret values in a text with their placeholders. */
  redact(text: string): string;
}

/** One dictation utterance emitted by the host speech service (`partial`, `phrase`, or `final`). */
export interface IDictationUtterance {
  readonly kind: "partial" | "phrase" | "final";
  readonly text: string;
  readonly sessionId?: string;
  readonly run?: number;
}
/** The narrow dictation port of the host (`ctx.dictationPort`, gated by `PluginCapability.Dictation`). */
export interface IDictationPort {
  /** Subscribe to dictation utterances; the returned callback unsubscribes. */
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void;
  /** True when a dictation session is actively listening. */
  isListening(): boolean;
  /** Stop the active dictation session, if any. */
  stop(): Promise<void>;
}
/** Plugin-provided dictation service (`ctx.dictation`), injected by downstream plugins such as `computer-use-dictation`. */
export interface IDictationService {
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void;
  onStop(listener: (utterance: IDictationUtterance) => void): () => void;
  isStopUtterance(text: string): boolean;
  isListening(): boolean;
  stop(): Promise<void>;
}
/** Plugin-provided computer-use service (`ctx.computerUse`), injected by downstream plugins such as `computer-use-dictation`. */
export interface IComputerUseService {
  /** True when at least one computer-use turn generation is active. */
  isActive(): boolean;
  /** Session IDs that currently have an active computer-use generation. */
  activeSessions(): readonly string[];
  /** Cancel all in-flight computer actions across every active generation. */
  cancelAll(): Promise<void>;
}
/** Plugin-provided Task Board service (`ctx.taskBoard`), injected by host methods and downstream plugins. */
export interface ITaskBoardService {
  /** Create an issue in the given unit of work (caller commits). */
  create(uow: unknown, caller: unknown, input: unknown): Promise<unknown>;
  /** Fetch one issue by id in the given unit of work. */
  get(uow: unknown, caller: unknown, issueId: string): Promise<unknown>;
  /** Fetch one issue by project id and number in the given unit of work. */
  getByNumber(uow: unknown, caller: unknown, projectId: string, number: number): Promise<unknown>;
  /** List issues matching a filter in the given unit of work. */
  list(uow: unknown, caller: unknown, input: unknown): Promise<readonly unknown[]>;
  /** Update an issue in the given unit of work (caller commits). */
  update(uow: unknown, caller: unknown, issueId: string, changes: unknown): Promise<unknown>;
  /** Append a comment to an issue in the given unit of work (caller commits). */
  comment(uow: unknown, caller: unknown, issueId: string, text: string): Promise<unknown>;
  /** List events for an issue in the given unit of work. */
  events(uow: unknown, caller: unknown, issueId: string): Promise<readonly unknown[]>;
  /** Whether a session requires a reviewer before closing an `in_review` issue. */
  reviewRequired(uow: unknown, sessionId: string): Promise<boolean>;
  /** Delegation lifecycle integration (`IDelegateLifecycle` in `@agent-harness/sessions`). */
  readonly delegation: unknown;
}
/** Kernel-provided plugin lifecycle service (`ctx.pluginLifecycle`) for active-run tracking and deferred disposal (`Draining`). */
export interface IPluginLifecycleService {
  /** Retain an active run against `pluginId`; returns an idempotent release callback. */
  retain(pluginId: string): () => void;
  /** Number of currently active retained runs for `pluginId`. */
  activeRuns(pluginId: string): number;
  /** Subscribe to drain transitions for `pluginId` (`true` on DrainStarted, `false` on DrainCancelled). */
  onDrain(pluginId: string, listener: (draining: boolean) => void): () => void;
}
/** Scoped instructions and optional tool grants a plugin attaches to named catalog agents while active. */
export interface IAgentExtension {
  readonly agents: readonly string[];
  readonly instructions?: string;
  readonly tools?: readonly string[];
}
/** Kernel-provided registry of plugin-contributed agent extensions (`ctx.agentExtensions`). */
export interface IAgentExtensionsService {
  register(id: string, extension: IAgentExtension, ctx: Context): () => void;
  forAgent(agentId: string): readonly IAgentExtension[];
}

/** What a plugin hook is in the `hooks` registry. Structural: the kernel does not import the agent package; the host maps it to the dispatcher's input. */
export interface IHookEntry {
  readonly event: string;
  readonly kind: "observe" | "gate";
  readonly matcher?: string | readonly string[] | null;
  readonly handler: (payload: Record<string, unknown>, call: { hookId: string; event: string; signal: AbortSignal; lookups: IHookLookups }) => unknown;
  readonly timeoutMs?: number;
  readonly failure?: "closed" | "open";
}

/**
 * What a plugin gives the agent for one turn. Structural: the kernel does not import the agent package, so the runtime is typed by its shape
 * (the host passes it on as an `IAiToolRuntime`: `tools(enabled)` lists, `invoke(call)` runs, `aclose()` ends it with the turn).
 */
export interface ITurnToolRuntime {
  readonly name?: string;
  readonly offersOwn?: boolean;
  tools(enabled: never): Promise<readonly unknown[]>;
  invoke(call: never): Promise<unknown>;
  unasked?(call: never): boolean;
  open?(): Promise<unknown>;
  aclose?(): Promise<void>;
}

/** What a turn-tools factory returns: the tools for the turn and an optional cleanup that runs when the turn ends (end, cancel or failure). */
export interface TurnToolsResult {
  readonly tools: ITurnToolRuntime;
  readonly cleanup?: () => void | Promise<void>;
}

/** The narrow view of a turn a turn-tools factory gets (the never-list boundary: no host, kernel root, dispatcher or approval answers). */
export interface TurnServices {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly signal: AbortSignal;
  log(message: string): void;
}

/**
 * What a `list` of turn tools is asked for: a session's tools, the tools of one project (null: no project), or (the settings screens have no session)
 * the tools of every project in `projectRoots` together with the user scope.
 */
export type TurnToolsQuery = { readonly sessionId: string } | { readonly projectRoot: string | null } | { readonly projectRoots: readonly string[] };

/** One tool a plugin lists for `tools.list` without running a turn. `skill` links it to a skill; `state` other than `active` shows it off. */
export interface TurnToolRow {
  readonly name: string;
  readonly description: string;
  readonly access: "read" | "write";
  readonly scope?: "user" | "project";
  readonly skill?: string | null;
  readonly state?: string;
}

/** What a plugin contributes to `turnTools`: a factory run at the start of each turn. Returning undefined offers nothing for that turn. */
export interface ITurnToolsEntry {
  /** The tools this entry would offer, for `tools.list` and `skills.list` (no turn runs), for the session, project or projects the query names. A throw or rejection lists nothing. */
  readonly list?: (query: TurnToolsQuery) => readonly TurnToolRow[] | Promise<readonly TurnToolRow[]>;
  readonly factory: (
    session: { readonly id: string },
    services: TurnServices,
    signal: AbortSignal,
  ) => TurnToolsResult | undefined | Promise<TurnToolsResult | undefined>;
}

/** Single-provider seams: exactly one plugin provides each, swapped by changing which one is mounted. */
export const SEAM_KEYS = ["storage", "clock", "embedding", "access", "screen", "traceStore", "tenant", "files", "extractors", "auth", "secrets"] as const;
export type SeamKey = (typeof SEAM_KEYS)[number];

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The model catalogue. */
    models: Registry<IModelEntry>;
    /** Model providers and bindings. */
    providers: Registry<IProviderEntry>;
    /** Agent harnesses: agent-harness, claude-code, pi. */
    harnesses: Registry<IHarnessEntry>;
    tools: Registry<IToolEntry>;
    skills: Registry<ISkillEntry>;
    /** The agents of the catalogue (docs/AGENTS.md): shipped, user, project and bundle definitions, by id. */
    agents: Registry<IAgentEntry>;
    /** The project types (a git repository, a plain folder): what tells which kind a folder is, by id. */
    projectTypes: Registry<IProjectTypeEntry>;
    /** The hooks plugins contribute (docs/HOOKS.md), by `plugin:<row>:<id>`; the host runs them after the builtin hooks. */
    hooks: Registry<IHookEntry>;
    /** The per-turn tools plugins contribute (docs/PLUGIN_CAPABILITIES.md, "Turn tools"), by `plugin:<row>:<id>`; the host unions them into the turn's tools. */
    turnTools: Registry<ITurnToolsEntry>;
    /** The delegate options plugins contribute (docs/PLUGIN_CAPABILITIES.md, "Delegate options"), by `plugin:<row>:<id>`; the host folds them into the delegate tools of a turn. */
    delegates: Registry<IDelegatesEntry>;
    /** The prompts that replace an operation's built-in text, by operation name. */
    prompts: Registry<IPromptEntry>;
    /** What a person starts by name (`/rename`): prompt templates, host actions, client actions. */
    commands: Registry<ICommandEntry>;
    /** What plugins put in the desktop app's slots (docs/specs/UI_SLOTS.md): validated manifest entries, stored as `<plugin>/<id>`. */
    ui: UiRegistry;
    /** Reads the command files of a session's working folder; provided by the commands directory row that turns it on. Absent: none. */
    commandsWorkspace: ICommandsWorkspaceService;
    /** The storage seam: one swappable provider. */
    storage: IStorageService;
    /** Time as a dependency. */
    clock: IClockService;
    /** The embedding model, once for facts, history search and the tools. Absent: none. */
    embedding: IEmbeddingService;
    /** Who may do what to a session. Absent: owner-only. */
    access: IAccessService;
    /** What hides free text before it is stored. Absent: free text is dropped. */
    screen: IScreenService;
    /** Where a turn's trace goes. Absent: no trace. */
    traceStore: ITraceStoreService;
    /** The tenant of the deployment. Absent: `default`. */
    tenant: ITenantService;
    /** Where the bytes of attachments live (`IFileStore` in `packages/sessions`). Absent: no file store, attachments are refused. */
    files: IFilesService;
    /** Who is calling: the authenticators that turn a bearer token into a caller (`IAuth` in `packages/sessions`). Absent: no API authentication. */
    auth: IAuthService;
    /** How a secret reference is resolved (`ISecretStore` in `packages/sessions`). Absent: environment references only. */
    secrets: ISecretsService;
    /** The history of the file-backed documents (agents, prompts, skills, MCP servers). Not a booted seam key: the host provides it. Absent: no history. */
    versions: IVersionsService;
    /** The plugin data service: collections a plugin declares (docs/PLUGIN_DATA.md). Not a booted seam key: the `data` row provides it. Absent: none. */
    data: IDataService;
    /** The plugin event service, `ctx.pluginEvents` (cordis owns `ctx.events`) (publish `plugin.<id>.**`, subscribe to granted topics). Not a booted seam key: the host provides it. Absent: plugins cannot publish or subscribe. */
    pluginEvents: IEventsService;
    /** The browser port, `ctx.browserAutomation` (needs the browser capability; docs/PLUGIN_CAPABILITIES.md). Not a booted seam key: the host provides it. Absent: no browser port. */
    browserAutomation: IBrowserAutomationPort;
    /** The computer port, `ctx.computerAutomation` (needs the computer capability; docs/PLUGIN_CAPABILITIES.md). Not a booted seam key: the host provides it. Absent: no computer port. */
    computerAutomation: IComputerAutomationPort;
    /** The narrow dictation port, `ctx.dictationPort` (needs the dictation capability). Not a booted seam key: the host provides it. */
    dictationPort: IDictationPort;
    /** Dictation service provided by `@agent-harness/plugin-dictation` for downstream plugins to `inject`. */
    dictation: IDictationService;
    /** Computer-use service provided by `@agent-harness/plugin-computer-tools` for downstream plugins to `inject`. */
    computerUse: IComputerUseService;
    /** Task Board service provided by `@agent-harness/plugin-task-board` for the host and downstream plugins to `inject`. */
    taskBoard: ITaskBoardService;
    /** Kernel-provided active-run and deferred-disposal lifecycle coordinator. */
    pluginLifecycle: IPluginLifecycleService;
    /** Kernel-provided agent-scoped instruction and optional tool extensions. */
    agentExtensions: IAgentExtensionsService;
    /** The extractors that turn attached documents into text units (`FileExtractors` in `packages/sessions`). Absent: nothing is ingested. */
    extractors: IExtractorsService;
  }
  interface Events {
    "registry/changed"(change: IRegistryChange): void;
  }
}

export class ModelsRegistry extends Registry<IModelEntry> {
  constructor(ctx: Context) {
    super(ctx, "models");
  }
}
export class ProvidersRegistry extends Registry<IProviderEntry> {
  constructor(ctx: Context) {
    super(ctx, "providers");
  }
}
export class HarnessesRegistry extends Registry<IHarnessEntry> {
  constructor(ctx: Context) {
    super(ctx, "harnesses");
  }
}
export class ProjectTypesRegistry extends Registry<IProjectTypeEntry> {
  constructor(ctx: Context) {
    super(ctx, "projectTypes");
  }
}
export class HooksRegistry extends Registry<IHookEntry> {
  constructor(ctx: Context) {
    super(ctx, "hooks");
  }
}
export class TurnToolsRegistry extends Registry<ITurnToolsEntry> {
  constructor(ctx: Context) {
    super(ctx, "turnTools");
  }
}
export class DelegatesRegistry extends Registry<IDelegatesEntry> {
  constructor(ctx: Context) {
    super(ctx, "delegates");
  }
}
export class ToolsRegistry extends Registry<IToolEntry> {
  constructor(ctx: Context) {
    super(ctx, "tools");
  }
}
export class SkillsRegistry extends Registry<ISkillEntry> {
  constructor(ctx: Context) {
    super(ctx, "skills");
  }
}

export class AgentsRegistry extends Registry<IAgentEntry> {
  constructor(ctx: Context) {
    super(ctx, "agents");
  }
}

export class PromptsRegistry extends Registry<IPromptEntry> {
  constructor(ctx: Context) {
    super(ctx, "prompts");
  }
}

export class CommandsRegistry extends Registry<ICommandEntry> {
  constructor(ctx: Context) {
    super(ctx, "commands");
  }
}

/** An entry the registry refused: names the id and lists every reason. */
export class InvalidUiEntryError extends Error {
  constructor(
    readonly id: string,
    readonly problems: readonly string[],
  ) {
    super(`ui entry "${id}" refused: ${problems.join("; ")}`);
    this.name = "InvalidUiEntryError";
  }
}

const LOCAL_UI_ID = /^[a-z0-9_.-]+$/;

/** The owner part of a stored id (`acme/pin` -> `acme`). */
export const uiOwnerOf = (id: string): string => id.slice(0, Math.max(0, id.indexOf("/")));

/** A manifest file a plugin refuses, as `UiRegistry.refusals()` lists it. */
export interface IUiRefused {
  readonly owner: string;
  readonly path: string;
  readonly message: string;
}

/** The owner name of a plugin row id (lower case, `-` for anything else; `host` for none). */
const uiOwnerOfRow = (row: string | undefined): string => (row ?? "host").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "host";

/**
 * The `ui` registry. A plugin registers a local id and a manifest; the entry is checked against the protocol's validator and stored as
 * `<owner>/<id>`, where the owner is the plugin's row id (made lower case with `-` for anything else). A plugin that is unmounted or
 * reloaded loses its entries, as in every registry, so a changed manifest is a reload away from the app.
 */
export class UiRegistry extends Registry<IUiEntry> {
  private readonly refused = new Map<string, readonly IUiRefused[]>();

  constructor(ctx: Context) {
    super(ctx, "ui");
  }

  /**
   * The manifest files the plugin of `ctx` refuses now (what its folder holds that does not read), replacing its earlier list. Cleared when
   * the plugin unmounts. A changed list emits `registry/changed` (kind `changed`) so a served revision stays in step.
   */
  setRefusals(ctx: Context, list: readonly { readonly path: string; readonly message: string }[]): void {
    const owner = uiOwnerOfRow((ctx.fiber as { entry?: { id: string } }).entry?.id);
    const next = list.map(({ path, message }) => ({ owner, path, message }));
    if (JSON.stringify(this.refused.get(owner) ?? []) === JSON.stringify(next)) {
      return;
    }
    if (!this.refused.has(owner)) {
      ctx.effect(() => () => {
        if (this.refused.delete(owner)) {
          this.changed("changed", owner);
        }
      });
    }
    if (next.length === 0) {
      this.refused.delete(owner);
    } else {
      this.refused.set(owner, next);
    }
    this.changed("changed", owner);
  }

  /** Every refusal of every owner, by owner then path. */
  refusals(): IUiRefused[] {
    return [...this.refused.values()].flat().sort((a, b) => (a.owner + a.path < b.owner + b.path ? -1 : 1));
  }

  override register(id: string, entry: IUiEntry, ctx: Context): () => void {
    const owner = uiOwnerOfRow((ctx.fiber as { entry?: { id: string } }).entry?.id);
    const stored = `${owner}/${id}`;
    const problems = LOCAL_UI_ID.test(id) ? uiEntryProblems(entry.manifest) : [`"${id}" is not a local id (lower case letters, digits, "_", "." and "-")`];
    const slot = entry.manifest["slot"];
    if (!(UI_SLOT_IDS as readonly unknown[]).includes(slot)) {
      // a slot exists only if the tables name it: say whose entry it is and what was meant
      const others = problems.filter((problem) => !problem.startsWith("slot:"));
      problems.splice(0, problems.length, uiUnknownSlotProblem(owner, slot), ...others);
    } else if (UI_SLOT_CARDINALITY[slot as keyof typeof UI_SLOT_CARDINALITY] === "one") {
      // a cell is the slot (and its key) at one priority: lower wins, so a different priority shadows, and the same one is a conflict
      const priority = entry.manifest["priority"] ?? 0;
      const rival = this.list().find(
        (found) => found.id !== stored && found.entry.manifest["slot"] === slot && found.entry.manifest["key"] === entry.manifest["key"] && (found.entry.manifest["priority"] ?? 0) === priority,
      );
      if (rival !== undefined) {
        problems.push(`slot "${String(slot)}" takes one entry per cell: "${stored}" and "${rival.id}" both sit at priority ${String(priority)}`);
      }
    }
    if (this.list().filter((found) => uiOwnerOf(found.id) === owner).length >= UI_LIMITS.entriesPerOwner) {
      problems.push(`a plugin may register at most ${UI_LIMITS.entriesPerOwner} entries`);
    }
    if (problems.length > 0) {
      throw new InvalidUiEntryError(stored, problems);
    }
    return super.register(stored, entry, ctx);
  }
}

/** The classes to mount, by key (what `bootHarness` mounts first). */
export const REGISTRY_SERVICES = {
  models: ModelsRegistry,
  providers: ProvidersRegistry,
  harnesses: HarnessesRegistry,
  tools: ToolsRegistry,
  skills: SkillsRegistry,
  prompts: PromptsRegistry,
  commands: CommandsRegistry,
  ui: UiRegistry,
  agents: AgentsRegistry,
  projectTypes: ProjectTypesRegistry,
  hooks: HooksRegistry,
  turnTools: TurnToolsRegistry,
  delegates: DelegatesRegistry,
} as const;
