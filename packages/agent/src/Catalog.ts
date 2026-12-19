/**
 * The lazy catalog of MCP tools (docs/specs/LAZY_CATALOG_PLAN.md, phase L1 and `list_mcps`): the model sees a short list of
 * what it could load, and loads what a request needs.
 *
 * - An MCP server's `loading` is `always` (its tools go to the model every request) or `on_demand` (the default: its tools
 *   are left out of the request until `load_tools` loads them). Built-in, plugin, own and client tools are always on.
 * - The catalog is built from what the turn already filtered: `AiToolSet.catalog` holds the tools of MCP servers past the
 *   enabled list, the permission deny rules and the approval check, so an entry the model could not call is not listed.
 * - Its message is **stored**, once, when its text changes (`records/Catalog.ts`), so it does not move the cached prefix.
 * - The loaded set only grows, lives in the transcript (`loadedIn`), and survives a resume; `resolveTools` merges
 *   always-on with loaded, sorted, and the invoke-time check (`toolset.enabled`) is the same set.
 *
 * The typed API the per-request check (`catalogue.select`, phase L2) uses:
 *
 *     type CatalogEntry                         one tool: { kind, server, name, description, loaded }
 *     catalogEntries(toolset)                   the entries, sorted by name
 *     catalogLoaded(toolset)                    the names offered now (always-on and loaded) among the catalog's
 *     selectTools(toolset, names, by)           validate against the catalog, add to the loaded set now (the next pass offers
 *                                               them), and return the step message that stores it: `{ added, refused, message }`
 *     skillToolsFor(toolset, skills, known)     what each skill's `allowed-tools` come to: names to load (in the catalog, not offered yet) and
 *                                               names that cannot be, each with a `SkillToolWhy`; never widens anything
 *     loadSkillTools(toolset, skills, known)    loads those names with `selectTools` (by `skill`) and returns the step message and the per-skill result
 *     catalogMessageFor(toolset, messages)      the step message to append when the catalog text changed since the transcript
 *                                               last stored one, else `null`
 *
 * `AiCatalog` is the agent's side: it holds the source of the servers, answers `serverOf` for `resolveTools`, and serves the
 * two always-on tools, `load_tools` and `list_mcps` (read-only, snake_case arguments, names in `CATALOG_TOOLS`).
 */

import { createHash } from "node:crypto";

import { z } from "zod";

import { CATALOG_TOOLS, MCP_LOADING, SKILL_TURN_TOOLS, type AiMessage, type McpLoading } from "@agent-harness/core";
import { AiCatalogShownSchema, AiToolsLoadedSchema, SKILL_LOADED_BY, SkillToolWhy, catalogShownIn } from "./records/Catalog";
import { stepMessage } from "./records/Messages";
import { AiToolAccess, AiToolErrorKind } from "./tools/Contract";
import type { AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec, IAiToolRuntime } from "./tools/Contract";
import { fnmatchCase } from "./tools/Fnmatch";
import { AiToolFailure, LocalRuntime } from "./tools/Local";
import type { AiServerOf, AiToolSet } from "./tools/Toolset";

/** The separator of a registry name, `<server>___<tool>`. */
const SEPARATOR = "___";

/** The longest first line of a tool's description the catalog shows. */
export const CATALOG_DESCRIPTION_CHARS = 160;

export const CATALOG_KINDS = { Tool: "tool" } as const;
export type CatalogKind = (typeof CATALOG_KINDS)[keyof typeof CATALOG_KINDS];

/** One thing the model could load. `name` is the registry name (`server___tool`), what `load_tools` and `select` take. */
export type CatalogEntry = {
  readonly kind: CatalogKind;
  readonly server: string;
  readonly name: string;
  /** The first line of the description, cut at `CATALOG_DESCRIPTION_CHARS`. */
  readonly description: string;
  /** In the request now: always on, or loaded. */
  readonly loaded: boolean;
};

/** A server as the catalog is told of it: the host's `McpServers.list()` is one. */
export type CatalogServer = {
  readonly id: string;
  readonly status: string;
  readonly loading: McpLoading;
  readonly tools: readonly { readonly name: string; readonly description: string; readonly access: string }[];
};

/** Where the agent learns of the MCP servers. Read at each turn: what is connected now. */
export interface ICatalogSource {
  servers(): readonly CatalogServer[];
}

/** The first line of `text`, cut with an ellipsis at `limit`. */
export function firstLine(text: string, limit: number = CATALOG_DESCRIPTION_CHARS): string {
  const line = (text.split("\n").find((one) => one.trim() !== "") ?? "").trim();
  return line.length <= limit ? line : `${line.slice(0, limit - 1).trimEnd()}…`;
}

const byName = (a: { readonly name: string }, b: { readonly name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** The catalog of a run's tool set: every tool of an MCP server it may use, sorted by name, loaded or not. */
export function catalogEntries(toolset: AiToolSet): CatalogEntry[] {
  return [...toolset.catalog.entries()]
    .map(([name, held]) => ({
      kind: CATALOG_KINDS.Tool,
      server: held.server,
      name,
      description: firstLine(held.spec.tool.description ?? ""),
      loaded: toolset.specs.has(name),
    }))
    .sort(byName);
}

/** The names of the catalog offered now (always on, or loaded). */
export function catalogLoaded(toolset: AiToolSet): string[] {
  return [...toolset.catalog.keys()].filter((name) => toolset.specs.has(name)).sort();
}

/**
 * The catalog message: the on-demand servers and their tools, `name: first line`, sorted. It leaves out what is loaded and
 * where a tool stands (the model reads its own tool list for that), so loading a tool does not change it. `null` while no
 * server loads on demand.
 */
export function catalogText(toolset: AiToolSet, entries: readonly CatalogEntry[] = catalogEntries(toolset)): string | null {
  const onDemand = entries.filter((entry) => {
    const item = toolset.catalog.get(entry.name);
    return item?.onDemand === true && item.viaSkill !== true;
  });
  if (onDemand.length === 0) {
    return null;
  }
  const servers = [...new Set(onDemand.map((entry) => entry.server))].sort();
  const lines = [
    "Tools you can load. This catalog replaces any earlier one. A tool in your tool list is loaded. Load the others with " +
      `\`${CATALOG_TOOLS.LoadTools}\` ({ server, tools }). See a server's tools with \`${CATALOG_TOOLS.ListMcps}\`. Find skills with \`skills\` op \`list\`.`,
  ];
  for (const server of servers) {
    lines.push("", `${server} (on demand):`);
    for (const entry of onDemand.filter((one) => one.server === server)) {
      const short = entry.name.startsWith(`${server}${SEPARATOR}`) ? entry.name.slice(server.length + SEPARATOR.length) : entry.name;
      lines.push(entry.description === "" ? `- ${short}` : `- ${short}: ${entry.description}`);
    }
  }
  return lines.join("\n");
}

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

const EMPTY_CATALOG = "No tools are loadable on demand now. This replaces any earlier tool catalog.";

/**
 * The step message that stores the catalog, when its text differs from the latest the transcript stored; `null` when it is
 * the same, or when there is none and none was shown. A catalog that went away (a server disconnected) is replaced by a
 * line that says so.
 */
export function catalogMessageFor(toolset: AiToolSet, messages: readonly AiMessage[]): AiMessage | null {
  const text = catalogText(toolset);
  const shown = catalogShownIn(messages);
  if (text === null && shown === null) {
    return null;
  }
  const now = text ?? EMPTY_CATALOG;
  const digest = digestOf(now);
  if (shown !== null && shown.digest === digest) {
    return null;
  }
  if (text === null && shown !== null && shown.text === EMPTY_CATALOG) {
    return null;
  }
  return stepMessage([AiCatalogShownSchema.parse({ digest, text: now })]);
}

/** Why a name cannot be loaded, or `null` when it can: not in the catalog, denied, or not enabled. */
function refusalOf(toolset: AiToolSet, name: string, known: ReadonlySet<string>): string | null {
  if (toolset.catalog.has(name)) {
    return null;
  }
  const withheld = toolset.withheld[name];
  if (withheld !== undefined) {
    return withheld === "denied" ? "a permission rule denies it" : `it needs a person's approval and nobody here can give it (${withheld})`;
  }
  return known.has(name) ? "it is not enabled for this session" : `it is not in the catalog (see \`${CATALOG_TOOLS.ListMcps}\`)`;
}

export type CatalogSelection = {
  /** Newly loaded, sorted. */
  readonly added: readonly string[];
  /** Name to why, for every name the catalog refused; when any, nothing was loaded (all or nothing). */
  readonly refused: Readonly<Record<string, string>>;
  /** The step message that stores the addition, to append to the turn; `null` when nothing was added. */
  readonly message: AiMessage | null;
};

/**
 * Adds registry names to the loaded set, for a node (the per-request check): every name is checked against the catalog (the
 * enabled list and the permission verdicts are already in it) before any is added; one refusal and none is. The tools are
 * offered from the next pass (`toolset.load`); the returned message stores it, so a resumed session has it back.
 */
export function selectTools(toolset: AiToolSet, names: Iterable<string>, by: string, known: ReadonlySet<string> = new Set()): CatalogSelection {
  const wanted = [...new Set(names)].sort();
  const refused: Record<string, string> = {};
  for (const name of wanted) {
    const why = refusalOf(toolset, name, known);
    if (why !== null) {
      refused[name] = why;
    }
  }
  if (Object.keys(refused).length > 0) {
    return { added: [], refused, message: null };
  }
  const added = wanted.filter((name) => !toolset.specs.has(name));
  toolset.load(added);
  return { added, refused, message: added.length === 0 ? null : stepMessage([AiToolsLoadedSchema.parse({ tools: added, by })]) };
}

/** A skill, as the load of its tools needs it: its name and its `allowed-tools` (`null`: none named). */
export type SkillNeeds = { readonly name: string; readonly allowedTools: readonly string[] | null };

/** What one skill's named tools came to: registry names to load, and those that cannot be, with why. */
export type SkillToolsResult = {
  readonly skill: string;
  readonly load: readonly string[];
  readonly unavailable: readonly { readonly name: string; readonly why: SkillToolWhy }[];
};

const GLOB = /[*?[]/;

/** `Bash(git *)` to `Bash`: an argument spec narrows a call, not which tool is named. */
function bareEntry(entry: string): string {
  const open = entry.indexOf("(");
  return (open < 0 ? entry : entry.slice(0, open)).trim();
}

/** The registry names an `allowed-tools` entry means among `universe`: exact, a glob, or a bare MCP tool name that is unique. */
function resolveEntry(entry: string, universe: ReadonlySet<string>): string[] {
  const name = bareEntry(entry);
  if (name === "") {
    return [];
  }
  if (GLOB.test(name)) {
    return [...universe].filter((one) => fnmatchCase(one, name));
  }
  if (universe.has(name)) {
    return [name];
  }
  const bare = [...universe].filter((one) => one.endsWith(`${SEPARATOR}${name}`));
  return bare.length === 1 ? bare : [];
}

/**
 * What the tools the skills name come to, per skill. A name already offered needs nothing; a catalog tool not offered yet is
 * to load; a denied or approval-gated one, one the session does not enable (`unserved`, or in `known`: every tool the servers
 * have) and an unknown one are `unavailable`. The result only names; nothing widens (`toolset.enabled` is not touched). The
 * tools a skill needs besides `allowed-tools` (`SKILL_TURN_TOOLS`) are named the same way.
 */
export function skillToolsFor(toolset: AiToolSet, skills: readonly SkillNeeds[], known: ReadonlySet<string> = new Set()): SkillToolsResult[] {
  const universe = new Set<string>([...toolset.specs.keys(), ...toolset.catalog.keys(), ...Object.keys(toolset.withheld), ...toolset.unserved, ...known]);
  return skills.map((skill) => {
    const load = new Set<string>();
    const unavailable = new Map<string, SkillToolWhy>();
    const entries = [...(skill.allowedTools ?? []), ...(SKILL_TURN_TOOLS[skill.name] ?? [])];
    for (const entry of entries) {
      const names = resolveEntry(entry, universe);
      if (names.length === 0) {
        unavailable.set(bareEntry(entry), SkillToolWhy.Missing);
      }
      for (const name of names) {
        if (toolset.specs.has(name)) {
          continue;
        }
        if (toolset.catalog.has(name)) {
          load.add(name);
        } else {
          unavailable.set(name, name in toolset.withheld ? SkillToolWhy.Denied : SkillToolWhy.Disabled);
        }
      }
    }
    return {
      skill: skill.name,
      load: [...load].sort(),
      unavailable: [...unavailable].map(([name, why]) => ({ name, why })),
    };
  });
}

export type SkillToolsLoad = {
  /** The step message that stores the load (`AiToolsLoaded`, by `skill`); `null` when nothing was added. */
  readonly message: AiMessage | null;
  /** Per skill: what it loaded (now offered) and what it could not. */
  readonly results: readonly SkillToolsResult[];
};

/**
 * Loads the deferred tools the skills name, for the turn: only names `skillToolsFor` found in the catalog go to
 * `selectTools` (it is all or nothing, so it is never handed a name it would refuse). A skill's `load` in the result is what
 * is offered now; a name the catalog refused anyway moves to its `unavailable` as `deferred_refused`.
 */
export function loadSkillTools(toolset: AiToolSet, skills: readonly SkillNeeds[], known: ReadonlySet<string> = new Set()): SkillToolsLoad {
  const results = skillToolsFor(toolset, skills, known);
  const wanted = [...new Set(results.flatMap((one) => one.load))];
  const selected = selectTools(toolset, wanted, SKILL_LOADED_BY);
  const refused = Object.keys(selected.refused);
  if (refused.length === 0) {
    return { message: selected.message, results };
  }
  return {
    message: null,
    results: results.map((one) => ({
      ...one,
      load: [],
      unavailable: [...one.unavailable, ...one.load.map((name) => ({ name, why: SkillToolWhy.DeferredRefused }))],
    })),
  };
}

/** A runtime that offers its tools only while `isOpen()` says so, and answers a call as the runtime does. */
class Gated implements IAiToolRuntime {
  constructor(
    private readonly inner: LocalRuntime,
    private readonly isOpen: () => boolean,
  ) {}

  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    return this.isOpen() ? await this.inner.tools(enabled) : [];
  }

  invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    return this.inner.invoke(call);
  }
}

/** The most conversations whose tool set the catalog keeps for its tools to read. */
export const MAX_VIEWS = 64;

/** What a run's tools are, as the two catalog tools read them: the live tool set and the servers it was built from. */
type View = { readonly toolset: AiToolSet; readonly servers: readonly CatalogServer[] };

/** The agent's side of the catalog: the servers, the per-conversation views, and the two tools. */
export class AiCatalog {
  private readonly views = new Map<string, View>();

  constructor(private readonly source: ICatalogSource) {}

  /** The servers connected now. */
  servers(): readonly CatalogServer[] {
    return this.source.servers();
  }

  /** `resolveTools`' question: which server a registry tool belongs to, from one reading of the servers. */
  serverOf(servers: readonly CatalogServer[]): AiServerOf {
    const owner = new Map<string, CatalogServer>();
    for (const server of servers) {
      for (const tool of server.tools) {
        owner.set(tool.name, server);
      }
    }
    return (name) => {
      const found = owner.get(name);
      return found === undefined ? null : { id: found.id, onDemand: found.loading === MCP_LOADING.OnDemand };
    };
  }

  /** A turn's tool set, for the tools of this conversation to read: set when the turn starts. */
  bind(conversationId: string | null, toolset: AiToolSet, servers: readonly CatalogServer[]): void {
    const key = conversationId ?? "";
    // bound: the oldest conversation's view goes when too many are held (a turn rebinds its own at start, so a live one is always fresh)
    this.views.delete(key);
    this.views.set(key, { toolset, servers });
    while (this.views.size > MAX_VIEWS) {
      this.views.delete(this.views.keys().next().value as string);
    }
  }

  private view(conversationId: string | null): View {
    const found = this.views.get(conversationId ?? "");
    if (found === undefined) {
      throw new AiToolFailure(AiToolErrorKind.Target, "no_catalog", "this session has no tool catalog");
    }
    return found;
  }

  /**
   * `load_tools` and `list_mcps`, always on. None while no server has a tool (nothing to look up or load), so a session with
   * no MCP server pays nothing.
   */
  runtime(): IAiToolRuntime {
    const runtime = new LocalRuntime();
    const hasTools = (): boolean => this.source.servers().some((server) => server.tools.length > 0);
    runtime.tool({
      name: CATALOG_TOOLS.ListMcps,
      description:
        "List MCP servers (status, loading, tool count, loaded count). With `server`: that server's tools, one-line " +
        "descriptions, no schemas. Load tools with `load_tools`.",
      access: AiToolAccess.Read,
      timeoutSeconds: 10,
      input: z.object({ server: z.string().optional() }),
      run: ({ server }, context): string => this.list(this.view(context.conversationId), server),
    });
    runtime.tool({
      name: CATALOG_TOOLS.LoadTools,
      description:
        "Load tools of an MCP server so you can call them. Pass `server` and tool names, or full names (`server___tool`). " +
        "All or nothing: one refused name loads none. Loaded tools join your tool list next step.",
      access: AiToolAccess.Read,
      timeoutSeconds: 10,
      input: z.object({ server: z.string().optional(), tools: z.array(z.string().min(1)).min(1) }),
      run: ({ server, tools }, context): string => this.load(this.view(context.conversationId), server, tools),
    });
    return new Gated(runtime, hasTools);
  }

  private list(view: View, server: string | undefined): string {
    const entries = catalogEntries(view.toolset);
    if (server === undefined) {
      const rows = [...view.servers]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((one) => {
          const own = entries.filter((entry) => entry.server === one.id);
          return { id: one.id, status: one.status, loading: one.loading, tools: own.length, loaded: own.filter((entry) => entry.loaded).length };
        });
      return JSON.stringify({ servers: rows }, null, 2);
    }
    const found = view.servers.find((one) => one.id === server);
    if (found === undefined) {
      return `No MCP server named '${server}'. Available: ${view.servers.map((one) => one.id).sort().join(", ") || "none"}.`;
    }
    const tools = entries
      .filter((entry) => entry.server === server)
      .map((entry) => ({
        name: entry.name,
        description: entry.description,
        access: view.toolset.catalog.get(entry.name)?.spec.access ?? AiToolAccess.Unknown,
        loaded: entry.loaded,
      }));
    return JSON.stringify({ server, status: found.status, loading: found.loading, tools }, null, 2);
  }

  private load(view: View, server: string | undefined, tools: readonly string[]): string {
    const known = new Set(view.servers.flatMap((one) => one.tools.map((tool) => tool.name)));
    if (server !== undefined && !view.servers.some((one) => one.id === server)) {
      throw new AiToolFailure(
        AiToolErrorKind.Target,
        "unknown_server",
        `No MCP server named '${server}'. Available: ${view.servers.map((one) => one.id).sort().join(", ") || "none"}.`,
      );
    }
    const names = tools.map((tool) => (server === undefined || tool.startsWith(`${server}${SEPARATOR}`) ? tool : `${server}${SEPARATOR}${tool}`));
    const loadedBefore = new Set(names.filter((name) => view.toolset.specs.has(name) && view.toolset.catalog.has(name)));
    const selected = selectTools(view.toolset, names, "load_tools", known);
    const problems = Object.entries(selected.refused);
    if (problems.length > 0) {
      throw new AiToolFailure(
        AiToolErrorKind.Target,
        "not_loadable",
        `Nothing was loaded. ${problems.map(([name, why]) => `'${name}': ${why}`).join("; ")}.`,
      );
    }
    const lines: string[] = [];
    if (selected.added.length > 0) {
      lines.push(`Loaded: ${selected.added.join(", ")}`);
    }
    if (loadedBefore.size > 0) {
      lines.push(`Already loaded: ${[...loadedBefore].sort().join(", ")}`);
    }
    lines.push("They are in your tool list from the next step.");
    return lines.join("\n");
  }
}
