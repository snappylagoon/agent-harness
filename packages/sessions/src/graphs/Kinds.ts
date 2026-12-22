import type { AiGraph } from "@agent-harness/agent";
import { operationsOfAspect } from "@agent-harness/core";
import type { AspectId, OperationId } from "@agent-harness/core";
import { HistoryStrategy } from "../records/Settings";
import type { SessionConfig } from "../records/Settings";

const GRAPH_ASPECTS: readonly AspectId[] = ["title", "memory", "summaries", "catalogue"];

export type SessionGraphKind = {
  readonly name: string;
  readonly description: string;
  readonly allows: ReadonlySet<OperationId>;
  readonly strategies: ReadonlySet<HistoryStrategy>;
  readonly projects: ReadonlySet<string>;
  readonly graphFor: ((config: SessionConfig) => AiGraph | null) | null;
};

export type SessionGraphKindInit = {
  readonly name: string;
  readonly description: string;
  readonly allows: Iterable<OperationId>;
  readonly strategies?: Iterable<HistoryStrategy>;
  readonly projects?: Iterable<string>;
  readonly graphFor?: ((config: SessionConfig) => AiGraph | null) | null;
};

export function sessionGraphKind(init: SessionGraphKindInit): SessionGraphKind {
  return {
    name: init.name,
    description: init.description,
    allows: new Set(init.allows),
    strategies: new Set(init.strategies ?? Object.values(HistoryStrategy)),
    projects: new Set(init.projects ?? []),
    graphFor: init.graphFor ?? null,
  };
}

function isSet(value: unknown): boolean {
  return value !== undefined && !(typeof value === "object" && value !== null && Object.values(value).every((inner) => inner === undefined));
}

export function graphAspectsSet(config: SessionConfig): AspectId[] {
  return GRAPH_ASPECTS.filter((aspect) => isSet(config.operations?.[aspect]));
}

export function sessionGraphKindProblems(kind: SessionGraphKind, config: SessionConfig): string[] {
  const found: string[] = [];
  for (const aspect of GRAPH_ASPECTS) {
    const group = config.operations?.[aspect];
    if (group === undefined) {
      continue;
    }
    const mine = operationsOfAspect(aspect);
    const { operations: overrides, ...own } = group as { readonly operations?: Readonly<Record<string, unknown>> } & Record<string, unknown>;
    if (isSet(own) && !mine.some((id) => kind.allows.has(id))) {
      found.push(`${aspect} is not a setting of the ${kind.name} session graph`);
    }
    for (const [name, value] of Object.entries(overrides ?? {})) {
      const id = `${aspect}.${name}` as OperationId;
      if (isSet(value) && !kind.allows.has(id)) {
        found.push(`${id} is not a setting of the ${kind.name} session graph`);
      }
    }
  }
  const options = (config.operations?.compaction?.options ?? {}) as { readonly strategy?: HistoryStrategy };
  const session = (config.operations?.compaction?.operations?.context?.options ?? {}) as { readonly strategy?: HistoryStrategy };
  for (const strategy of [options.strategy, session.strategy]) {
    if (strategy !== undefined && !kind.strategies.has(strategy)) {
      found.push(`the ${kind.name} session graph does not support the ${strategy} history strategy`);
    }
  }
  return [...new Set(found)].sort();
}

const KINDS = new Map<string, SessionGraphKind>();

export function registerGraphKind(kind: SessionGraphKind): SessionGraphKind {
  if (KINDS.has(kind.name)) {
    throw new Error(`the session graph '${kind.name}' is already registered`);
  }
  KINDS.set(kind.name, kind);
  return kind;
}

export function graphKind(name: string): SessionGraphKind | null {
  return KINDS.get(name) ?? null;
}

export function graphKinds(): readonly SessionGraphKind[] {
  return [...KINDS.values()];
}
