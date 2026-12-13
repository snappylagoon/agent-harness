/** What an embedding pass reports (`EmbedOutcome`), its constants, and the sums of it. */

import { VectorOwnerKind } from "../records";

/**
 * The usage record's purpose (and message id): spend of no turn. The embedding of memory and search is NOT an operation (it has no
 * aspect, no run, no settings of its own: it is the host's search index at work), so it is the one ledger purpose that is neither
 * `turn` nor an operation's id.
 */
export const EMBEDDING_PURPOSE = "memory_embedding";
/** The usage record's session: the tenant's spend, no session's (defined once, in `OperationRuns.ts`). */
export { NO_SESSION } from "../OperationRuns";

/**
 * The most inputs (chunks, files) one pass of edges or summaries sends to the model. A message of megabytes is thousands of
 * chunks: one pass that embeds them all holds its unit (and, over SQLite, the writer) for minutes. Past it an owner is
 * continued in the next pass, from the chunks it has, at no cost in attempts.
 */
export const MAX_INPUTS_PER_PASS = 256;

/**
 * How long an embedder's claim on its owners lasts (a lease): long enough for a pass (the model calls, the writes, the judge of
 * each fact), short enough that a dead embedder's owners are taken again soon. A pass that outlives it risks a duplicate call.
 */
export const CLAIM_LEASE_MS = 10 * 60 * 1000;

/** The kinds the drain takes, in the order a pass takes them. */
export const EMBEDDING_KINDS: readonly VectorOwnerKind[] = [
  VectorOwnerKind.MemoryFact,
  VectorOwnerKind.Edge,
  VectorOwnerKind.TurnSummary,
  VectorOwnerKind.FileUnit,
];

export type KindOutcome = {
  /** Owners taken from the queue. */
  claimed: number;
  /** Owners that now have every vector they are to have. */
  embedded: number;
  /** Owners tried and not complete: one attempt more each. */
  failed: number;
  /** Of those, the ones that reached `maxAttempts`. */
  givenUp: number;
};

export type EmbedOutcome = {
  /** Owners taken from the queue (all kinds). */
  readonly claimed: number;
  /** Owners embedded completely (all kinds). */
  readonly embedded: number;
  /** Owners tried and not complete: one attempt more each. */
  readonly failed: number;
  /** Of those, the ones that reached `maxAttempts`: no embedder takes them again. */
  readonly givenUp: number;
  /** Calls made to the model. */
  readonly calls: number;
  /** Vectors written. */
  readonly vectors: number;
  /** Parts not embedded and recorded as skipped (unsupported media, a tool call, ...): never failures. */
  readonly skipped: number;
  /** Facts given a cluster (`resolveMemory`). */
  readonly resolved: number;
  /** The judge failed: one attempt more each, claimed again. */
  readonly unresolved: number;
  /** Judge calls made. */
  readonly judged: number;
  /** Facts a resolved fact now stands for (an update or a contradiction). */
  readonly superseded: number;
  /** Extracted facts removed because a tombstone of their boundary holds their statement. */
  readonly tombstoned: number;
  /** Facts whose neighbour scan stopped at its bound (`NEIGHBOUR_SCAN_BOUND`): their near-duplicates among older facts were not looked for. */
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
