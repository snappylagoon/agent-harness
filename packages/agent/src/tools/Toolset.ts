import type { AiCaller } from "@agent-harness/core/Caller";
import type { AiTool } from "@agent-harness/core/ToolDefinition";
import {
  AiToolAccess,
  aiToolListLists,
  aiToolListOf,
  type AiToolList,
  type AiToolSpec,
  type IAiToolRuntime,
} from "./Contract";
import { AiPermissionSettingsSchema, verdictFor, type AiPermissionSettings } from "./Permissions";

/** A tool of an MCP server, as the lazy catalog holds it: where it comes from and whether it waits to be loaded. */
export type AiCatalogTool = {
  readonly spec: AiToolSpec;
  readonly server: string;
  /** The server's tools are left out of `specs` until loaded. */
  readonly onDemand: boolean;
  /** True when deferred for an on-demand skill (`SKILL_TURN_TOOLS`) rather than an MCP server. */
  readonly viaSkill?: boolean;
};

/** Which server a registry tool belongs to, and whether that server loads on demand; `null` for any other tool. */
export type AiServerOf = (toolName: string) => { readonly id: string; readonly onDemand: boolean; readonly viaSkill?: boolean } | null;

/**
 * The tools of one run: what a runtime serves of the enabled list, and what the run may offer.
 *
 * `resolveTools` lists the enabled tools from its runtime once. An enabled tool the runtime does not serve is left out
 * and named in `unserved`; a tool that needs a person's approval is left out too when nobody can approve it, so the
 * model is never offered what it could not use. The `enabled` list it carries is exactly the served names: what every
 * invoke checks, so a run can call nothing beyond what it was offered.
 *
 * With a lazy catalog (`Catalog.ts`) the tools of an `on_demand` MCP server are left out of `specs` and `enabled` until
 * `load` adds them, so they cannot be called before.
 */
export type AiToolSet = {
  /** What the run may call, by name (code-unit order), client tools last. Changes in place when `load` adds tools. */
  readonly specs: ReadonlyMap<string, AiToolSpec>;
  /** Exactly the served names. Changes in place with `specs`. */
  readonly enabled: AiToolList;
  /** Asked for by name, and the runtime does not serve them. */
  readonly unserved: readonly string[];
  /** A tool that needs a yes nobody can give, and why. */
  readonly withheld: Readonly<Record<string, string>>;
  /**
   * The tools of MCP servers the run may use (past the same filters as `specs`), loaded or not, by name. A tool of an
   * `on_demand` server is in here but not in `specs` until it is loaded. Empty when the run has no catalog.
   */
  readonly catalog: ReadonlyMap<string, AiCatalogTool>;
  /**
   * Adds `names` to the loaded set and offers them from now on (grow-only, idempotent). The set holds any name given: a name
   * outside `catalog` is offered when the runtime serves it, as every tool is, so callers validate against `catalog` first (`selectTools`). It changes `specs` and `enabled` **in place**, so every copy of the step and the invoke-time check see it,
   * and a tool loaded in one pass is offered in the next.
   */
  readonly load: (names: Iterable<string>) => void;
};

/** An empty tool set: nothing served. */
export function emptyToolSet(): AiToolSet {
  return { specs: new Map(), enabled: aiToolListOf([]), unserved: [], withheld: {}, catalog: new Map(), load: () => undefined };
}

/** The definitions the model is shown, by name. */
export function aiToolSetTools(set: AiToolSet): AiTool[] {
  return [...set.specs.values()].map((spec) => spec.tool);
}

export async function resolveTools(
  runtime: IAiToolRuntime | null | undefined,
  enabled: AiToolList,
  options: {
    canApprove: boolean;
    autoApprove?: AiToolAccess | null;
    permissions?: AiPermissionSettings | null;
    caller?: AiCaller | null;
    /** The names the caller asked for, so those the runtime does not serve are reported. */
    named?: Iterable<string>;
    /**
     * Tools no runtime serves because the person answers them (`ask_user_question`): offered when the enabled list
     * lists them.
     */
    clientTools?: readonly AiToolSpec[];
    /**
     * The lazy catalog: which server a tool belongs to, and the names already loaded (the session's loaded set). A tool of
     * an `on_demand` server that is not loaded is left out of the offer, and `toolset.load` adds it later.
     */
    catalog?: { readonly serverOf: AiServerOf; readonly loaded?: Iterable<string> };
  },
): Promise<AiToolSet> {
  const permissions = options.permissions ?? AiPermissionSettingsSchema.parse({});
  const listed = enabled.every || enabled.names.size > 0;
  // an agent's own tools are offered whatever the grant says
  const offersOwn = runtime?.offersOwn === true;
  const specs: readonly AiToolSpec[] =
    runtime !== null && runtime !== undefined && (listed || offersOwn) ? await runtime.tools(enabled) : [];
  const withheld: Record<string, string> = {};
  const permitted: AiToolSpec[] = [];
  for (const spec of specs) {
    const verdict = verdictFor(spec, permissions, { autoApprove: options.autoApprove ?? null, caller: options.caller ?? null }).verdict;
    if (verdict === "deny") {
      // a deny rule: the model is never shown it
      withheld[spec.tool.name] = "denied";
    } else if ((verdict === "ask" || verdict === "check") && !options.canApprove) {
      // it may need a yes nobody here can give
      withheld[spec.tool.name] = spec.access === AiToolAccess.Unknown ? "unclassified" : "needs_approval";
    } else {
      permitted.push(spec);
    }
  }
  // The request starts with its tools, so their order must not depend on when a runtime registered them (an MCP
  // reconnect moves its tools to the end of the registry): sorted by code-unit name, never by locale. The client
  // tools come last, in the order given: a fixed slot.
  permitted.sort((a, b) => (a.tool.name < b.tool.name ? -1 : a.tool.name > b.tool.name ? 1 : 0));
  const clientTools = (options.clientTools ?? []).filter((spec) => aiToolListLists(enabled, spec.tool.name));
  const serverOf = options.catalog?.serverOf ?? null;
  const loaded = new Set(options.catalog?.loaded ?? []);
  const catalog = new Map<string, AiCatalogTool>();
  for (const spec of permitted) {
    const server = serverOf?.(spec.tool.name) ?? null;
    if (server !== null) {
      catalog.set(spec.tool.name, { spec, server: server.id, onDemand: server.onDemand, ...(server.viaSkill === true ? { viaSkill: true } : {}) });
    }
  }
  const served = new Set([...permitted, ...clientTools].map((spec) => spec.tool.name));
  const offeredSpecs = new Map<string, AiToolSpec>();
  const offeredNames = new Set<string>();
  // what the run offers now: the permitted tools but the on-demand ones not loaded yet, then the client tools
  const offer = (): void => {
    offeredSpecs.clear();
    offeredNames.clear();
    const waiting = (name: string): boolean => (catalog.get(name)?.onDemand ?? false) && !loaded.has(name);
    for (const spec of [...permitted.filter((one) => !waiting(one.tool.name)), ...clientTools]) {
      offeredSpecs.set(spec.tool.name, spec);
      offeredNames.add(spec.tool.name);
    }
  };
  offer();
  return {
    specs: offeredSpecs,
    enabled: Object.freeze({ names: offeredNames, every: false }),
    unserved: [...(options.named ?? [])].filter((name) => !served.has(name)),
    withheld,
    catalog,
    load: (names) => {
      for (const name of names) {
        loaded.add(name);
      }
      offer();
    },
  };
}
