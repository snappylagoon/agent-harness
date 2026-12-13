/** The facts' side of a pass: claim, embed, write (one short unit), resolve. The write unit's locks are the order in `SessionEmbedding.ts`'s header. */

import type { MemoryEmbedding } from "../MemoryQuery";
import type { ClaimLease } from "../repositories/Embeddings";
import { VectorOwnerKind, newSessionVector } from "../records";
import type { SessionMemory, SessionVector } from "../records";
import { needsResolving, resolveMemory, ResolveContext } from "./SessionMemoryResolution";
import type { MemoryResolution } from "./SessionMemoryResolution";
import { type SessionEnv } from "./Support";
import { type MutableOutcome, emptyOutcome } from "./SessionEmbeddingOutcome";
import { type Profile, type Counts, type Slot, vectorsOf, byTenant, attempt } from "./SessionEmbeddingModel";

// ── facts ──────────────────────────────────────────────────────────────────────

type Tally = {
  embedded: number;
  failed: number;
  givenUp: number;
  unresolved: number;
  judged: number;
  superseded: number;
  tombstoned: number;
  scanCut: number;
};


export async function embedFacts(env: SessionEnv, embedding: MemoryEmbedding, profile: Profile, counts: Counts, lease: ClaimLease): Promise<MutableOutcome> {
  const outcome = emptyOutcome();
  // (a) claim, in a short unit: the rows are read and claimed (a lease) and the unit ends, so nothing is held while the model is called
  const facts = [...(await env.uow.memories.claimUnembedded(embedding.batch, embedding.maxAttempts, embedding.model, lease))];
  // each fact's vector of this model: the one it had, or the one made below; a vector another model made is not one (it is replaced)
  const vectorOf = new Map<string, SessionVector>();
  for (const one of await env.uow.vectors.ofOwners(VectorOwnerKind.MemoryFact, facts.map((fact) => fact.id), embedding.model)) {
    vectorOf.set(one.ownerId, one);
  }
  const have = new Set(vectorOf.keys());
  await env.uow.commit();
  if (facts.length === 0) {
    return outcome;
  }
  // (b) embed, with no unit open and no lock held
  const pending = facts.filter((fact) => !have.has(fact.id));
  const ordered: SessionMemory[] = [];
  const slots: Slot[] = [];
  for (const group of byTenant(pending.map((fact) => ({ tenant: fact.tenant, fact })))) {
    const found = await vectorsOf(env, embedding, profile, group.map((one) => one.fact.statement), group[0]?.tenant ?? "", counts);
    slots.push(...found);
    ordered.push(...group.map((one) => one.fact));
  }
  const tally: Tally = { embedded: 0, failed: 0, givenUp: 0, unresolved: 0, judged: 0, superseded: 0, tombstoned: 0, scanCut: 0 };
  // (c) write, in a short unit that checks first what the facts are now
  await writeFactVectors(env, embedding, ordered, slots, vectorOf, tally, counts);
  // (d) resolve, each fact in units of its own
  const embedded = new Set(vectorOf.keys());
  const resolved = await resolveAll(env, embedding, facts.filter((fact) => needsResolving(fact, embedded)), vectorOf, tally);
  outcome.claimed = facts.length;
  outcome.embedded = tally.embedded;
  outcome.failed = tally.failed;
  outcome.givenUp = tally.givenUp;
  outcome.resolved = resolved;
  outcome.unresolved = tally.unresolved;
  outcome.judged = tally.judged;
  outcome.superseded = tally.superseded;
  outcome.tombstoned = tally.tombstoned;
  outcome.scanCut = tally.scanCut;
  Object.assign(outcome.byKind[VectorOwnerKind.MemoryFact], {
    claimed: facts.length,
    embedded: tally.embedded,
    failed: tally.failed,
    givenUp: tally.givenUp,
  });
  return outcome;
}

/**
 * The vectors the model gave `ordered` (`slots`, in the same order), or one attempt more for a fact it was asked about and gave
 * none, in one short unit, committed: the sessions' keys (skip locked, so a session an op holds is left for the next pass), then
 * the facts' rows (skip locked). A fact gone since the claim (removed, its session deleted) or held by another unit is **not
 * written**: its vector would have no owner, so it is left, with nothing charged. One that got a vector from another embedder
 * meanwhile keeps that one.
 */
async function writeFactVectors(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  ordered: readonly SessionMemory[],
  slots: readonly Slot[],
  vectorOf: Map<string, SessionVector>,
  tally: Tally,
  counts: Counts,
): Promise<void> {
  const held = await env.uow.sessions.holdKeys(ordered.map((fact) => fact.sessionId));
  const live = new Set((await env.uow.memories.lockEach(ordered.filter((fact) => held.has(fact.sessionId)).map((fact) => fact.id))).map((fact) => fact.id));
  const madeMeanwhile = new Set((await env.uow.vectors.ofOwners(VectorOwnerKind.MemoryFact, [...live], embedding.model)).map((one) => one.ownerId));
  const now = env.clock.now();
  const written: string[] = [];
  for (const [index, fact] of ordered.entries()) {
    const slot = slots[index];
    const vector = slot?.vector ?? null;
    if (!live.has(fact.id) || (vector === null && slot?.state === "untried")) {
      // gone or busy, or never asked this pass (the model was failing): the fact stays queued with its attempts as they were
      continue;
    }
    if (madeMeanwhile.has(fact.id)) {
      continue;
    }
    if (vector !== null) {
      const made = newSessionVector({
        ownerKind: VectorOwnerKind.MemoryFact,
        ownerId: fact.id,
        tenant: fact.tenant,
        sessionId: fact.sessionId,
        model: embedding.model,
        vector,
        embeddedAt: now,
      });
      await env.uow.vectors.write(made);
      // the fact's vector is this model's alone: one another model made (a requeue that ran during an older pass) is replaced
      await env.uow.vectors.deleteOfOwnerExcept(VectorOwnerKind.MemoryFact, fact.id, embedding.model);
      written.push(fact.id);
      counts.vectors += 1;
      vectorOf.set(fact.id, made);
      tally.embedded += 1;
    } else {
      tally.failed += 1;
      if (await attempt(env, VectorOwnerKind.MemoryFact, fact.id, fact.tenant, embedding, "the embedding model gave no vector")) {
        tally.givenUp += 1;
      }
    }
  }
  await env.uow.memories.setEmbeddingModel(written, embedding.model);
  await env.uow.commit();
}

/**
 * Resolve `facts`, oldest first, each in units of its own (`resolveMemory` commits): a boundary's advisory lock is taken for one
 * fact's write and let go, so no embedder holds one boundary's lock while it waits for another's. How many were resolved. A
 * fact whose resolution raised (a lost connection, a deadlock the server broke) is rolled back and left for the next pass.
 */
async function resolveAll(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  facts: readonly SessionMemory[],
  vectorOf: ReadonlyMap<string, SessionVector>,
  tally: Tally,
): Promise<number> {
  const context = new ResolveContext();
  let resolved = 0;
  for (const fact of facts) {
    let result: MemoryResolution;
    try {
      result = await resolveMemory(env, fact, { context, vector: vectorOf.get(fact.id) ?? null });
    } catch (error) {
      console.warn(`memory resolution: fact ${fact.id} could not be resolved this pass`, error);
      await env.uow.rollback();
      continue;
    }
    tally.judged += result.judged === true ? 1 : 0;
    tally.superseded += result.superseded?.length ?? 0;
    tally.scanCut += result.scanCut === true ? 1 : 0;
    if (result.action === "unresolved") {
      tally.unresolved += 1;
      if (await attempt(env, VectorOwnerKind.MemoryFact, fact.id, fact.tenant, embedding, "the resolution could not decide")) {
        tally.givenUp += 1;
      }
      await env.uow.commit();
    } else if (result.action === "tombstoned") {
      tally.tombstoned += 1;
    } else if (result.action !== "deferred") {
      resolved += 1;
    }
  }
  return resolved;
}
