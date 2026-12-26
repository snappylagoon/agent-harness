import type { Context } from "@deepseek-ai/cordis";
import type { AiCaller } from "@agent-harness/core";

import type { IAssignableAgentsEntry } from "./AssignableAgents";

import type {
  IAccessService,
  IAgentEntry,
  IClockService,
  IDataService,
  IEventsService,
  ICommandEntry,
  IUserPromptEntry,
  IUserPromptsWorkspaceService,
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

export const REGISTRY_KEYS = ["models", "providers", "harnesses", "tools", "skills", "prompts", "userPrompts", "commands", "ui", "agents", "projectTypes", "hooks", "turnTools", "assignableAgents", "delegates"] as const;
export type RegistryKey = (typeof REGISTRY_KEYS)[number];

export interface IBrowserReceipt {
  readonly kind: string;
  readonly [field: string]: unknown;
}
export interface IBrowserActionView {
  readonly id: string;
  readonly pageId?: string;
  readonly state: { readonly phase: string; readonly receipt?: IBrowserReceipt };
}
export interface IBrowserCaptureView {
  readonly id: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly mediaType: string;
}
export interface IBrowserCall {
  readonly callId: string;
  readonly caller: AiCaller;
  readonly pageId?: string;
  readonly signal?: AbortSignal;
  readonly action: { readonly kind: string; readonly [field: string]: unknown };
}
export interface IBrowserGeneration {
  check(): void;
  restriction(): Promise<{ readonly profiles: readonly object[] } | undefined>;
  prepare(call: IBrowserCall): Promise<string>;
  await(actionId: string, signal: AbortSignal): Promise<IBrowserActionView>;
  capture(captureId: string, caller: AiCaller): Promise<IBrowserCaptureView>;
  cancelAll(): Promise<void>;
}
export interface IBrowserAutomationPort {
  begin(sessionId: string, turnId?: string): IBrowserGeneration | { readonly unavailable: true };
  checkSecrets(text: string): void;
  redact(text: string): string;
}

export interface IDictationUtterance {
  readonly kind: "partial" | "phrase" | "final";
  readonly text: string;
  readonly sessionId?: string;
  readonly run?: number;
}
export interface IDictationPort {
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void;
  isListening(): boolean;
  stop(): Promise<void>;
}
export interface IDictationService {
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void;
  onStop(listener: (utterance: IDictationUtterance) => void): () => void;
  isStopUtterance(text: string): boolean;
  isListening(): boolean;
  stop(): Promise<void>;
}
export interface IComputerUseService {
  isActive(): boolean;
  activeSessions(): readonly string[];
  cancelAll(): Promise<void>;
}

export const ComputerUnavailableReason = { Os: "os", NoTurn: "no_turn", NoController: "no_controller", ElevatedHost: "elevated_host" } as const;
export type ComputerUnavailableReasonName = (typeof ComputerUnavailableReason)[keyof typeof ComputerUnavailableReason];

export interface IComputerReceipt {
  readonly kind: string;
  readonly [field: string]: unknown;
}
export interface IComputerActionView {
  readonly id: string;
  readonly targetId?: string;
  readonly state: { readonly phase: string; readonly receipt?: IComputerReceipt };
}
export interface IComputerCaptureView {
  readonly id: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly mediaType: string;
}
export interface IComputerCall {
  readonly callId: string;
  readonly caller: AiCaller;
  readonly signal?: AbortSignal;
  readonly targetId?: string;
  readonly action: { readonly kind: string; readonly [field: string]: unknown };
}
export interface IComputerGeneration {
  check(): void;
  restriction(): Promise<{ readonly profiles: readonly object[] } | undefined>;
  prepare(call: IComputerCall): Promise<string>;
  await(actionId: string, signal: AbortSignal): Promise<IComputerActionView>;
  capture(captureId: string, caller: AiCaller): Promise<IComputerCaptureView>;
  pixels(captureId: string, caller: AiCaller): Promise<{ readonly mediaType: "image/png"; readonly data: Uint8Array } | null>;
  cancelAll(): Promise<void>;
}
export interface IComputerAutomationPort {
  begin(sessionId: string, turnId?: string): IComputerGeneration | { readonly unavailable: true; readonly reason: ComputerUnavailableReasonName };
  beginWhenBound?(sessionId: string, turnId: string | undefined, signal: AbortSignal): Promise<IComputerGeneration | { readonly unavailable: true; readonly reason: ComputerUnavailableReasonName }>;
  checkSecrets(text: string): void;
  redact(text: string): string;
}

export interface IDictationUtterance {
  readonly kind: "partial" | "phrase" | "final";
  readonly text: string;
  readonly sessionId?: string;
  readonly run?: number;
}
export interface IDictationPort {
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void;
  isListening(): boolean;
  stop(): Promise<void>;
}
export interface IDictationService {
  subscribe(listener: (utterance: IDictationUtterance) => void): () => void;
  onStop(listener: (utterance: IDictationUtterance) => void): () => void;
  isStopUtterance(text: string): boolean;
  isListening(): boolean;
  stop(): Promise<void>;
}
export interface IComputerUseService {
  isActive(): boolean;
  activeSessions(): readonly string[];
  cancelAll(): Promise<void>;
}
export interface ITaskBoardService {
  create(uow: unknown, caller: unknown, input: unknown): Promise<unknown>;
  get(uow: unknown, caller: unknown, issueId: string): Promise<unknown>;
  getByNumber(uow: unknown, caller: unknown, projectId: string, number: number): Promise<unknown>;
  list(uow: unknown, caller: unknown, input: unknown): Promise<readonly unknown[]>;
  update(uow: unknown, caller: unknown, issueId: string, changes: unknown): Promise<unknown>;
  comment(uow: unknown, caller: unknown, issueId: string, text: string): Promise<unknown>;
  events(uow: unknown, caller: unknown, issueId: string): Promise<readonly unknown[]>;
  createMilestone(uow: unknown, caller: unknown, input: unknown): Promise<unknown>;
  listMilestones(uow: unknown, caller: unknown, projectId: string): Promise<readonly unknown[]>;
  updateMilestone(uow: unknown, caller: unknown, input: unknown): Promise<unknown>;
  reviewRequired(uow: unknown, sessionId: string): Promise<boolean>;
  readonly assignment?: unknown;
  /** @deprecated Use assignment. */
  readonly delegation: unknown;
}
export interface IPluginLifecycleService {
  retain(pluginId: string): () => void;
  activeRuns(pluginId: string): number;
  onDrain(pluginId: string, listener: (draining: boolean) => void): () => void;
}
export interface IAgentExtension {
  readonly agents: readonly string[];
  readonly instructions?: string;
  readonly tools?: readonly string[];
}
export interface IAgentExtensionsService {
  register(id: string, extension: IAgentExtension, ctx: Context): () => void;
  forAgent(agentId: string): readonly IAgentExtension[];
}

export interface IHookEntry {
  readonly event: string;
  readonly kind: "observe" | "gate";
  readonly matcher?: string | readonly string[] | null;
  readonly handler: (payload: Record<string, unknown>, call: { hookId: string; event: string; signal: AbortSignal; lookups: IHookLookups }) => unknown;
  readonly timeoutMs?: number;
  readonly failure?: "closed" | "open";
}

export interface ITurnToolRuntime {
  readonly name?: string;
  readonly offersOwn?: boolean;
  tools(enabled: never): Promise<readonly unknown[]>;
  invoke(call: never): Promise<unknown>;
  unasked?(call: never): boolean;
  open?(): Promise<unknown>;
  aclose?(): Promise<void>;
}

export interface TurnToolsResult {
  readonly tools: ITurnToolRuntime;
  readonly cleanup?: () => void | Promise<void>;
}

export interface TurnServices {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly signal: AbortSignal;
  log(message: string): void;
}

export type TurnToolsQuery = { readonly sessionId: string } | { readonly projectRoot: string | null } | { readonly projectRoots: readonly string[] };

export interface TurnToolRow {
  readonly name: string;
  readonly description: string;
  readonly access: "read" | "write";
  readonly scope?: "user" | "project";
  readonly skill?: string | null;
  readonly state?: string;
}

export interface ITurnToolsEntry {
  readonly list?: (query: TurnToolsQuery) => readonly TurnToolRow[] | Promise<readonly TurnToolRow[]>;
  readonly factory: (
    session: { readonly id: string },
    services: TurnServices,
    signal: AbortSignal,
  ) => TurnToolsResult | undefined | Promise<TurnToolsResult | undefined>;
}

export const SEAM_KEYS = ["storage", "clock", "embedding", "access", "screen", "traceStore", "tenant", "files", "extractors", "auth", "secrets"] as const;
export type SeamKey = (typeof SEAM_KEYS)[number];

declare module "@deepseek-ai/cordis" {
  interface Context {
    models: Registry<IModelEntry>;
    providers: Registry<IProviderEntry>;
    harnesses: Registry<IHarnessEntry>;
    tools: Registry<IToolEntry>;
    skills: Registry<ISkillEntry>;
    agents: Registry<IAgentEntry>;
    projectTypes: Registry<IProjectTypeEntry>;
    hooks: Registry<IHookEntry>;
    turnTools: Registry<ITurnToolsEntry>;
    assignableAgents: Registry<IAssignableAgentsEntry>;
    /** @deprecated Use assignableAgents. */
    delegates: Registry<IAssignableAgentsEntry>;
    prompts: Registry<IPromptEntry>;
    userPrompts: Registry<IUserPromptEntry>;
    commands: Registry<ICommandEntry>;
    ui: UiRegistry;
    userPromptsWorkspace: IUserPromptsWorkspaceService;
    storage: IStorageService;
    clock: IClockService;
    embedding: IEmbeddingService;
    access: IAccessService;
    screen: IScreenService;
    traceStore: ITraceStoreService;
    tenant: ITenantService;
    files: IFilesService;
    auth: IAuthService;
    secrets: ISecretsService;
    versions: IVersionsService;
    data: IDataService;
    pluginEvents: IEventsService;
    browserAutomation: IBrowserAutomationPort;
    computerAutomation: IComputerAutomationPort;
    dictationPort: IDictationPort;
    dictation: IDictationService;
    computerUse: IComputerUseService;
    taskBoard: ITaskBoardService;
    pluginLifecycle: IPluginLifecycleService;
    agentExtensions: IAgentExtensionsService;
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
export class AssignableAgentsRegistry extends Registry<IAssignableAgentsEntry> {
  constructor(ctx: Context) {
    super(ctx, "delegates");
    ctx.provide("assignableAgents", this);
  }
}
export { AssignableAgentsRegistry as DelegatesRegistry };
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

export class UserPromptsRegistry extends Registry<IUserPromptEntry> {
  constructor(ctx: Context) {
    super(ctx, "userPrompts");
  }
}

export class CommandsRegistry extends Registry<ICommandEntry> {
  constructor(ctx: Context) {
    super(ctx, "commands");
  }
}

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

export const uiOwnerOf = (id: string): string => id.slice(0, Math.max(0, id.indexOf("/")));

export interface IUiRefused {
  readonly owner: string;
  readonly path: string;
  readonly message: string;
}

const uiOwnerOfRow = (row: string | undefined): string => (row ?? "host").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "host";

export class UiRegistry extends Registry<IUiEntry> {
  private readonly refused = new Map<string, readonly IUiRefused[]>();

  constructor(ctx: Context) {
    super(ctx, "ui");
  }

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

  refusals(): IUiRefused[] {
    return [...this.refused.values()].flat().sort((a, b) => (a.owner + a.path < b.owner + b.path ? -1 : 1));
  }

  override register(id: string, entry: IUiEntry, ctx: Context): () => void {
    const owner = uiOwnerOfRow((ctx.fiber as { entry?: { id: string } }).entry?.id);
    const stored = `${owner}/${id}`;
    const problems = LOCAL_UI_ID.test(id) ? uiEntryProblems(entry.manifest) : [`"${id}" is not a local id (lower case letters, digits, "_", "." and "-")`];
    const slot = entry.manifest["slot"];
    if (!(UI_SLOT_IDS as readonly unknown[]).includes(slot)) {
      const others = problems.filter((problem) => !problem.startsWith("slot:"));
      problems.splice(0, problems.length, uiUnknownSlotProblem(owner, slot), ...others);
    } else if (UI_SLOT_CARDINALITY[slot as keyof typeof UI_SLOT_CARDINALITY] === "one") {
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

export const REGISTRY_SERVICES = {
  models: ModelsRegistry,
  providers: ProvidersRegistry,
  harnesses: HarnessesRegistry,
  tools: ToolsRegistry,
  skills: SkillsRegistry,
  prompts: PromptsRegistry,
  userPrompts: UserPromptsRegistry,
  commands: CommandsRegistry,
  ui: UiRegistry,
  agents: AgentsRegistry,
  projectTypes: ProjectTypesRegistry,
  hooks: HooksRegistry,
  turnTools: TurnToolsRegistry,
  assignableAgents: AssignableAgentsRegistry,
  delegates: AssignableAgentsRegistry,
} as const;
