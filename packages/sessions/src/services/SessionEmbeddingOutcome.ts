
import { VectorOwnerKind } from "../records";

export const EMBEDDING_PURPOSE = "memory_embedding";
export { NO_SESSION } from "../OperationRuns";

export const MAX_INPUTS_PER_PASS = 256;

export const CLAIM_LEASE_MS = 10 * 60 * 1000;

export const EMBEDDING_KINDS: readonly VectorOwnerKind[] = [
  VectorOwnerKind.MemoryFact,
  VectorOwnerKind.Edge,
  VectorOwnerKind.TurnSummary,
  VectorOwnerKind.FileUnit,
];

export type KindOutcome = {
  claimed: number;
  embedded: number;
  failed: number;
  givenUp: number;
};

export type EmbedOutcome = {
  readonly claimed: number;
  readonly embedded: number;
  readonly failed: number;
  readonly givenUp: number;
  readonly calls: number;
  readonly vectors: number;
  readonly skipped: number;
  readonly resolved: number;
  readonly unresolved: number;
  readonly judged: number;
  readonly superseded: number;
  readonly tombstoned: number;
  readonly scanCut: number;
  readonly byKind: Readonly<Record<VectorOwnerKind, KindOutcome>>;
};

function emptyKinds(): Record<VectorOwnerKind, KindOutcome> {
  return {
    memory_fact: { claimed: 0, embedded: 0, failed: 0, givenUp: 0 },
    edge: { claimed: 0, embedded: 0, failed: 0, givenUp: 0 },
    turn_summary: { claimed: 0, embedded: 0, failed: 0, givenUp: 0 },
    file_unit: { claimed: 0, embedded: 0, failed: 0, givenUp: 0 },
  };
}

const NUMERIC_KEYS = [
  "claimed",
  "embedded",
  "failed",
  "givenUp",
  "calls",
  "vectors",
  "skipped",
  "resolved",
  "unresolved",
  "judged",
  "superseded",
  "tombstoned",
  "scanCut",
] as const;

export type MutableOutcome = { -readonly [K in keyof EmbedOutcome]: EmbedOutcome[K] extends number ? number : EmbedOutcome[K] };

export function emptyOutcome(): MutableOutcome {
  return {
    claimed: 0,
    embedded: 0,
    failed: 0,
    givenUp: 0,
    calls: 0,
    vectors: 0,
    skipped: 0,
    resolved: 0,
    unresolved: 0,
    judged: 0,
    superseded: 0,
    tombstoned: 0,
    scanCut: 0,
    byKind: emptyKinds(),
  };
}

export function addInto(total: MutableOutcome, pass: EmbedOutcome): void {
  for (const key of NUMERIC_KEYS) {
    total[key] += pass[key];
  }
  const kinds = total.byKind as Record<VectorOwnerKind, KindOutcome>;
  for (const kind of EMBEDDING_KINDS) {
    for (const key of ["claimed", "embedded", "failed", "givenUp"] as const) {
      kinds[kind][key] += pass.byKind[kind][key];
    }
  }
}
