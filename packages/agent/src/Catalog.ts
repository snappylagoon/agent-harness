
import { createHash } from "node:crypto";

import { z } from "zod";

import { SKILL_TURN_TOOLS, type AiMessage } from "@agent-harness/core/Authoring";
import { CATALOG_TOOLS, MCP_LOADING, type McpLoading } from "@agent-harness/core/CatalogNames";
import { AiCatalogShownSchema, AiToolsLoadedSchema, SKILL_LOADED_BY, SkillToolWhy, catalogShownIn } from "./records/Catalog";
import { stepMessage } from "./records/Messages";
import { AiToolAccess, AiToolErrorKind } from "./tools/Contract";
import type { AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec, IAiToolRuntime } from "./tools/Contract";
import { fnmatchCase } from "./tools/Fnmatch";
import { AiToolFailure, LocalRuntime } from "./tools/Local";
import type { AiServerOf, AiToolSet } from "./tools/Toolset";

const SEPARATOR = "___";
export const HOST_TOOL_GROUP = "agha:tools";

export const CATALOG_DESCRIPTION_CHARS = 160;

export const CATALOG_KINDS = { Tool: "tool" } as const;
export type CatalogKind = (typeof CATALOG_KINDS)[keyof typeof CATALOG_KINDS];

export type CatalogEntry = {
  readonly kind: CatalogKind;
  readonly server: string;
  readonly name: string;
  readonly description: string;
  readonly loaded: boolean;
};

export type CatalogServer = {
  readonly id: string;
  readonly status: string;
  readonly loading: McpLoading;
  readonly tools: readonly { readonly name: string; readonly description: string; readonly access: string }[];
};

export interface ICatalogSource {
  servers(): readonly CatalogServer[];
}

export function firstLine(text: string, limit: number = CATALOG_DESCRIPTION_CHARS): string {
  const line = (text.split("\n").find((one) => one.trim() !== "") ?? "").trim();
  return line.length <= limit ? line : `${line.slice(0, limit - 1).trimEnd()}…`;
}

const byName = (a: { readonly name: string }, b: { readonly name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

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

export function catalogLoaded(toolset: AiToolSet): string[] {
  return [...toolset.catalog.keys()].filter((name) => toolset.specs.has(name)).sort();
}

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
  readonly added: readonly string[];
  readonly refused: Readonly<Record<string, string>>;
  readonly message: AiMessage | null;
};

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

export type SkillNeeds = { readonly name: string; readonly allowedTools: readonly string[] | null };

export type SkillToolsResult = {
  readonly skill: string;
  readonly load: readonly string[];
  readonly unavailable: readonly { readonly name: string; readonly why: SkillToolWhy }[];
};

const GLOB = /[*?[]/;

function bareEntry(entry: string): string {
  const open = entry.indexOf("(");
  return (open < 0 ? entry : entry.slice(0, open)).trim();
}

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
  readonly message: AiMessage | null;
  readonly results: readonly SkillToolsResult[];
};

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

export const MAX_VIEWS = 64;

type View = { readonly toolset: AiToolSet; readonly servers: readonly CatalogServer[] };

export class AiCatalog {
  private readonly views = new Map<string, View>();

  constructor(private readonly source: ICatalogSource, private readonly progressive = false) {}

  servers(): readonly CatalogServer[] {
    return this.source.servers();
  }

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

  bind(conversationId: string | null, toolset: AiToolSet, servers: readonly CatalogServer[]): void {
    const key = conversationId ?? "";
    this.views.delete(key);
    const local = this.progressive ? [{ id: HOST_TOOL_GROUP, status: "connected", loading: MCP_LOADING.OnDemand, tools: [] }] : [];
    this.views.set(key, { toolset, servers: [...servers, ...local] });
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

  runtime(): IAiToolRuntime {
    const runtime = new LocalRuntime();
    const hasTools = (): boolean => this.progressive || this.source.servers().some((server) => server.tools.length > 0);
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
    const names = tools.map((tool) => (server === undefined || server === HOST_TOOL_GROUP || tool.startsWith(`${server}${SEPARATOR}`) ? tool : `${server}${SEPARATOR}${tool}`));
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
    if (this.progressive) {
      lines.push(JSON.stringify(names.map((name) => view.toolset.specs.get(name)?.tool).filter((tool) => tool !== undefined)));
    }
    lines.push("They are in your tool list from the next step.");
    return lines.join("\n");
  }
}
