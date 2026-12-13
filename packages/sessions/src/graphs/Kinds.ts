import type { AiGraph } from "@agent-harness/agent";
import { operationsOfAspect } from "@agent-harness/core";
import type { AspectId, OperationId } from "@agent-harness/core";
import { HistoryStrategy } from "../records/Settings";
import type { SessionConfig } from "../records/Settings";

/**
 * The aspects a kind decides on: a setting of one is refused where the kind does not read it. The others (`decisions`,
 * `permission`) are the agent's own on every kind.
 */
const GRAPH_ASPECTS: readonly AspectId[] = ["title", "memory", "summaries", "catalogue"];

/**
 * A session graph kind: a family of sessions, and what it reads of a session's settings.
 *
 * A session type says which kind its sessions are (`SessionRuntime.graph`). A kind owns the settings only it has: it
 * allows some of the operations (`operations.<aspect>`, in `GRAPH_ASPECTS`), and may refuse more (a history strategy it does
 * not support). A write that sets what its kind does not allow is refused before it is stored, naming the operation.
 *
 * The kinds are a registry, so a new family of sessions is a new `SessionGraphKind` registered here and the services do
 * not change. A kind also says what the journal keeps of the records its graph makes (`projects`) and the `AiGraph` its
 * sessions run when the harness is `internal` (`graphFor`); how it prepares a turn's first context is added the same way.
 */
export type SessionGraphKind = {
  readonly name: string;
  readonly description: string;
  /** The operations this kind reads the settings of. */
  readonly allows: ReadonlySet<OperationId>;
  /** The history strategies it supports. */
  readonly strategies: ReadonlySet<HistoryStrategy>;
  /** What the journal keeps of its records: `title`, `summary`, `memory`. */
  readonly projects: ReadonlySet<string>;
  /** The nodes it asks the loop to run; null: the default loop. */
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

/** A kind (the Python dataclass's constructor): every strategy is supported unless `strategies` narrows them. */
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

/** The aspects `config.operations` sets that a session graph decides on (`GRAPH_ASPECTS`): what a type with no session graph may not set. */
export function graphAspectsSet(config: SessionConfig): AspectId[] {
  return GRAPH_ASPECTS.filter((aspect) => isSet(config.operations?.[aspect]));
}

/** What `config.operations` sets that this kind does not allow, one sentence each; none when it is all the kind's. */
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
  const options = (config.operations?.summaries?.options ?? {}) as { readonly strategy?: HistoryStrategy };
  const session = (config.operations?.summaries?.operations?.session?.options ?? {}) as { readonly strategy?: HistoryStrategy };
  for (const strategy of [options.strategy, session.strategy]) {
    if (strategy !== undefined && !kind.strategies.has(strategy)) {
      found.push(`the ${kind.name} session graph does not support the ${strategy} history strategy`);
    }
  }
  return [...new Set(found)].sort();
}

const KINDS = new Map<string, SessionGraphKind>();

/** Add a kind. A name is taken once: registering it again is a mistake, not a replacement. */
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
