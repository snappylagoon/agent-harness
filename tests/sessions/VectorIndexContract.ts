import { describe, expect, test } from "bun:test";

import { createVisibility } from "@agent-harness/sessions/Access";
import { FileUnitKind, VectorOwnerKind, newSessionFile, newSessionFileUnit, newSessionVector } from "@agent-harness/sessions/records/index";
import type { NearestQuery } from "@agent-harness/sessions/repositories/VectorIndex";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { seedSession } from "../db/support";

// The rules of `IVectorIndex` (the default brute-force one): the database decides the candidates, the index only ranks them.

const T1 = "acme";
const T2 = "other";
const at = (minute: number): Date => new Date(Date.UTC(2026, 0, 1, 12, minute));

/** Sessions of ann and bob in tenant `acme`, one of carol in `other`; each has one owner of the same vector, so only the rules tell them apart. */
export async function world(open: () => Promise<ISessionUnitOfWork>) {
  const uow = await open();
  const vectors = [
    { name: "ann", tenant: T1, vector: [1, 0], minute: 1 },
    { name: "bob", tenant: T1, vector: [0.6, 0.8], minute: 2 },
    { name: "carol", tenant: T2, vector: [1, 0], minute: 3 },
  ];
  for (const one of vectors) {
    const { session } = await seedSession(uow, { ownerId: one.name, tenant: one.tenant });
    await uow.vectorIndex.put(
      newSessionVector({ ownerKind: "turn_summary", ownerId: one.name, tenant: one.tenant, sessionId: session.id, model: "m", vector: one.vector, embeddedAt: at(one.minute) }),
    );
  }
  await uow.commit();
  return uow;
}

/**
 * The same three sessions as `world`, each with one file and one unit of it whose vector is the owner `file-<name>` (the unit's id): the
 * rules of a `file_unit` owner are those of any owner, and a unit whose file was deleted is no candidate (the file row only marked).
 */
export async function fileUnitWorld(open: () => Promise<ISessionUnitOfWork>, deleted: readonly string[] = []) {
  const uow = await open();
  for (const [order, one] of [{ name: "ann", tenant: T1 }, { name: "bob", tenant: T1 }, { name: "carol", tenant: T2 }].entries()) {
    const { session } = await seedSession(uow, { ownerId: one.name, tenant: one.tenant });
    const file = newSessionFile({ tenant: one.tenant, sessionId: session.id, name: `${one.name}.pdf`, mediaType: "application/pdf", bytes: 1, sha256: "c".repeat(64), storeKey: `${one.tenant}/k`, createdBy: one.name });
    await uow.sessionFiles.add(file);
    const unit = newSessionUnit(one.tenant, session.id, file.id, `file-${one.name}`);
    await uow.sessionFileUnits.replaceForFile(file.id, [unit]);
    await uow.vectorIndex.put(newSessionVector({ ownerKind: VectorOwnerKind.FileUnit, ownerId: unit.id, tenant: one.tenant, sessionId: session.id, model: "m", vector: [1, 0], embeddedAt: at(order + 1) }));
    if (deleted.includes(one.name)) {
      await uow.sessionFiles.markDeleted(file.id, at(9));
    }
  }
  await uow.commit();
  return uow;
}

const newSessionUnit = (tenant: string, sessionId: string, fileId: string, id: string) =>
  ({ ...newSessionFileUnit({ tenant, sessionId, fileId, unitIndex: 0, kind: FileUnitKind.Page, label: "page 1", text: "text", extractor: "pdf", extractorVersion: "1" }), id });

/** What a history search passes with its candidates: no filter of its own. */
const NO_FILTERS = { sessionTypes: null, labels: null, since: null, until: null, timeline: "active", edge: null } as const;

export const askUnits = (extra: Partial<NearestQuery["within"]> = {}): NearestQuery =>
  ask({ ownerKind: VectorOwnerKind.FileUnit, candidates: NO_FILTERS, ...extra });

export const ask = (extra: Partial<NearestQuery["within"]> = {}, rest: Partial<NearestQuery> = {}): NearestQuery => ({
  vector: [1, 0],
  model: "m",
  k: 10,
  scanLimit: 100,
  within: { kind: "history", tenant: T1, ownerKind: "turn_summary", visible: createVisibility({ everything: true, tenant: T1 }), ...extra } as NearestQuery["within"],
  ...rest,
});

/** The rules every `IVectorIndex` keeps (the default brute force, and the opt-in pgvector one): `open` gives a unit of work on a fresh store. `timeoutMs` is the per-test ceiling of a server-backed index (`setDefaultTimeout` of another file in the same process decides the default, so it is not relied on). */
export function vectorIndexRules(name: string, open: () => Promise<ISessionUnitOfWork>, timeoutMs?: number): void {
  describe(`the vector index: ${name}`, () => {
    test("ranks by cosine, nearest first, and keeps Float32 precision", async () => {
      const found = await (await world(open)).vectorIndex.nearest(ask());
      expect(found.hits.map((hit) => hit.ownerId)).toEqual(["ann", "bob"]);
      expect(found.hits[1]?.score).toBeCloseTo(0.6, 6);
    }, timeoutMs);

    test("k limits the owners returned", async () => {
      const found = await (await world(open)).vectorIndex.nearest(ask({}, { k: 1 }));
      expect(found.hits.map((hit) => hit.ownerId)).toEqual(["ann"]);
    }, timeoutMs);

    test("tenant bound: another tenant's vector is never a candidate, whatever the visibility says", async () => {
      const found = await (await world(open)).vectorIndex.nearest(ask({ visible: createVisibility({ everything: true }) }));
      expect(found.hits.map((hit) => hit.ownerId)).not.toContain("carol");
    }, timeoutMs);

    test("visibility: only the sessions the caller may view are ranked", async () => {
      const found = await (await world(open)).vectorIndex.nearest(ask({ visible: createVisibility({ ownerIds: ["bob"], tenant: T1 }) }));
      expect(found.hits.map((hit) => hit.ownerId)).toEqual(["bob"]);
    }, timeoutMs);

    test.each([
      ["everything in the tenant", {}, [], ["file-ann", "file-bob"]],
      ["only the sessions the caller may view", { visible: createVisibility({ ownerIds: ["bob"], tenant: T1 }) }, [], ["file-bob"]],
      ["never another tenant's, whatever the visibility says", { visible: createVisibility({ everything: true }) }, [], ["file-ann", "file-bob"]],
      ["not a unit of a deleted file", {}, ["bob"], ["file-ann"]],
    ])("file units: %s", async (_name, within, deleted, expected) => {
      const found = await (await fileUnitWorld(open, deleted)).vectorIndex.nearest(askUnits(within));
      expect(found.hits.map((hit) => hit.ownerId).sort()).toEqual(expected);
    }, timeoutMs);

    test("remove drops every vector of an owner", async () => {
      const uow = await world(open);
      expect(await uow.vectorIndex.remove("turn_summary", "ann")).toBe(1);
      expect((await uow.vectorIndex.nearest(ask())).hits.map((hit) => hit.ownerId)).toEqual(["bob"]);
    }, timeoutMs);
  });
}
