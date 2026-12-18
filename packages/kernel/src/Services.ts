import type { Context } from "@deepseek-ai/cordis";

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
