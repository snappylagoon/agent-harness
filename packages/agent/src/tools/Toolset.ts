import type { AiCaller } from "@agent-harness/core/Authoring";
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

export type AiCatalogTool = {
  readonly spec: AiToolSpec;
  readonly server: string;
  readonly onDemand: boolean;
  readonly viaSkill?: boolean;
};

export type AiServerOf = (toolName: string) => { readonly id: string; readonly onDemand: boolean; readonly viaSkill?: boolean } | null;

export type AiToolSet = {
  readonly specs: ReadonlyMap<string, AiToolSpec>;
  readonly enabled: AiToolList;
  readonly unserved: readonly string[];
  readonly withheld: Readonly<Record<string, string>>;
  readonly catalog: ReadonlyMap<string, AiCatalogTool>;
  readonly progressive?: boolean;
  readonly load: (names: Iterable<string>) => void;
};

export function emptyToolSet(): AiToolSet {
  return { specs: new Map(), enabled: aiToolListOf([]), unserved: [], withheld: {}, catalog: new Map(), load: () => undefined };
}

export function aiToolSetTools(set: AiToolSet): AiTool[] {
  return [...set.specs.values()].map((spec) => spec.tool);
}

export async function resolveTools(
  runtime: IAiToolRuntime | null | undefined,
  enabled: AiToolList,
  options: {
    canApprove: boolean;
    progressive?: boolean;
    autoApprove?: AiToolAccess | null;
    permissions?: AiPermissionSettings | null;
    caller?: AiCaller | null;
    named?: Iterable<string>;
    clientTools?: readonly AiToolSpec[];
    catalog?: { readonly serverOf: AiServerOf; readonly loaded?: Iterable<string> };
  },
): Promise<AiToolSet> {
  const permissions = options.permissions ?? AiPermissionSettingsSchema.parse({});
  const listed = enabled.every || enabled.names.size > 0;
  const offersOwn = runtime?.offersOwn === true;
  const specs: readonly AiToolSpec[] =
    runtime !== null && runtime !== undefined && (listed || offersOwn) ? await runtime.tools(enabled) : [];
  const withheld: Record<string, string> = {};
  const permitted: AiToolSpec[] = [];
  for (const spec of specs) {
    const verdict = verdictFor(spec, permissions, { autoApprove: options.autoApprove ?? null, caller: options.caller ?? null }).verdict;
    if (verdict === "deny") {
      withheld[spec.tool.name] = "denied";
    } else if ((verdict === "ask" || verdict === "check") && !options.canApprove) {
      withheld[spec.tool.name] = spec.access === AiToolAccess.Unknown ? "unclassified" : "needs_approval";
    } else {
      permitted.push(spec);
    }
  }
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
    ...(options.progressive === true ? { progressive: true } : {}),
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
