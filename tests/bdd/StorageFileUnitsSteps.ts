import { expect } from "bun:test";

import {
  FileIngestState,
  FileUnitKind,
  VectorOwnerKind,
  newEmbeddingJob,
  newSessionFile,
  newSessionFileUnit,
  newSessionVector,
} from "@agent-harness/sessions/records/index";
import type { SessionFileUnit } from "@agent-harness/sessions/records/index";
import { createVisibility } from "@agent-harness/sessions/Access";
import { inUnit, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { World } from "./World";

// The conformance steps of the text units (`session_file_units`): what every database must do the same. The session is the one
// `a pending turn is committed` seeds.

const files = new WeakMap<World, Map<string, string>>();
const old = new WeakMap<World, string[]>();

const idsOf = (world: World): Map<string, string> => {
  let ids = files.get(world);
  if (ids === undefined) {
    ids = new Map();
    files.set(world, ids);
  }
  return ids;
};

const unitOf = (fileId: string, sessionId: string, index: number): SessionFileUnit =>
  newSessionFileUnit({
    tenant: "acme",
    sessionId,
    fileId,
    unitIndex: index,
    kind: FileUnitKind.Page,
    label: `page ${index + 1}`,
    text: `text of page ${index + 1}`,
    extractor: "pdf",
    extractorVersion: "1",
  });

const unitsOf = (fileId: string, sessionId: string, count: number): SessionFileUnit[] =>
  Array.from({ length: count }, (_, index) => unitOf(fileId, sessionId, index));

steps.step("the file {string} has {int} units", async (world: World, label: string, count: number) => {
  const store = storeOf(world);
  const file = newSessionFile({ tenant: "acme", sessionId: store.session!.id, name: `${label}.pdf`, mediaType: "application/pdf", bytes: 3, sha256: "a".repeat(64), storeKey: "acme/k", createdBy: "ann" });
  idsOf(world).set(label, file.id);
  await inUnit(store, async (uow) => {
    await uow.sessionFiles.add(file);
    await uow.sessionFileUnits.replaceForFile(file.id, unitsOf(file.id, store.session!.id, count));
  });
});

steps.step("the units of {string} from {int} to {int} are {string}", async (world: World, label: string, from: number, to: number, listed: string) => {
  const units = await inUnit(storeOf(world), async (uow) => await uow.sessionFileUnits.listByFile(idsOf(world).get(label)!, { from, to }));
  expect(units.map((unit) => unit.unitIndex).join(",")).toBe(listed);
});

steps.step("the unit {int} of {string} reads back as it was", async (world: World, index: number, label: string) => {
  const store = storeOf(world);
  const fileId = idsOf(world).get(label)!;
  const [listed] = await inUnit(store, async (uow) => await uow.sessionFileUnits.listByFile(fileId, { from: index, to: index }));
  const read = await inUnit(store, async (uow) => await uow.sessionFileUnits.get(listed!.id));
  expect(read).toEqual({ ...unitOf(fileId, store.session!.id, index), id: listed!.id, createdAt: read!.createdAt });
  expect(read!.createdAt).toBeInstanceOf(Date);
  expect(await inUnit(store, async (uow) => await uow.sessionFileUnits.get("no-such-unit"))).toBeNull();
});

steps.step("{string} counts {int} units", async (world: World, label: string, expected: number) => {
  expect(await inUnit(storeOf(world), async (uow) => await uow.sessionFileUnits.countByFile(idsOf(world).get(label)!))).toBe(expected);
});

steps.step("every unit of {string} has a vector and a job", async (world: World, label: string) => {
  const store = storeOf(world);
  const units = await inUnit(store, async (uow) => await uow.sessionFileUnits.listByFile(idsOf(world).get(label)!));
  old.set(world, units.map((unit) => unit.id));
  await inUnit(store, async (uow) => {
    for (const unit of units) {
      await uow.vectors.write(newSessionVector({ ownerKind: VectorOwnerKind.FileUnit, ownerId: unit.id, tenant: "acme", sessionId: store.session!.id, model: "fake:embed", vector: [1, 0] }));
      await uow.embeddingJobs.enqueue(newEmbeddingJob({ ownerKind: VectorOwnerKind.FileUnit, ownerId: unit.id, tenant: "acme", model: "fake:embed" }));
    }
  });
});

steps.step("the units of {string} are replaced by {int} unit", async (world: World, label: string, count: number) => {
  const store = storeOf(world);
  const fileId = idsOf(world).get(label)!;
  await inUnit(store, async (uow) => await uow.sessionFileUnits.replaceForFile(fileId, unitsOf(fileId, store.session!.id, count)));
});

steps.step("the units are removed for the {word}", async (world: World, scope: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    if (scope === "file") {
      await uow.sessionFileUnits.deleteForFile(idsOf(world).get("a")!);
    } else {
      await uow.sessionFileUnits.deleteForSession(store.session!.id);
    }
  });
});

steps.step("the units are removed with the session", async (world: World) => {
  const store = storeOf(world);
  const fileId = idsOf(world).get("a")!;
  // what a session's deletion does: its file rows go first (and take their units), then the session
  await inUnit(store, async (uow) => {
    await uow.sessionFiles.deleteForSession(store.session!.id);
    await uow.sessions.delete(store.session!.id);
  });
  expect(await inUnit(store, async (uow) => await uow.sessionFileUnits.countByFile(fileId))).toBe(0);
});

steps.step("no vector or job is left of the old units", async (world: World) => {
  const ids = old.get(world)!;
  await inUnit(storeOf(world), async (uow) => {
    expect((await uow.vectors.ownersWithVectors(VectorOwnerKind.FileUnit, ids)).size).toBe(0);
    for (const id of ids) {
      expect(await uow.embeddingJobs.get(VectorOwnerKind.FileUnit, id)).toBeNull();
    }
  });
});

steps.step("a second unit at index {int} of {string} is refused", async (world: World, index: number, label: string) => {
  const store = storeOf(world);
  const fileId = idsOf(world).get(label)!;
  await expect(
    inUnit(store, async (uow) => await uow.sessionFileUnits.replaceForFile(fileId, [unitOf(fileId, store.session!.id, index), unitOf(fileId, store.session!.id, index)])),
  ).rejects.toThrow();
});

const taken = new WeakMap<World, number>();
const CLAIM_BASE = Date.UTC(2026, 0, 1);

steps.step("the file {string} waits for extraction with {int} tries", async (world: World, label: string, tries: number) => {
  const store = storeOf(world);
  const file = newSessionFile({
    tenant: "acme",
    sessionId: store.session!.id,
    name: `${label}.pdf`,
    mediaType: "application/pdf",
    bytes: 3,
    sha256: "b".repeat(64),
    storeKey: "acme/k2",
    createdBy: "ann",
    ingestState: FileIngestState.Pending,
    ingestAttempts: tries,
  });
  idsOf(world).set(label, file.id);
  await inUnit(store, async (uow) => await uow.sessionFiles.add(file));
});

steps.step("extraction is claimed at minute {int} under a limit of {int}", async (world: World, minute: number, limit: number) => {
  const at = new Date(CLAIM_BASE + minute * 60_000);
  const lease = { by: `claimer-${minute}`, at, until: new Date(at.getTime() + 10 * 60_000) };
  taken.set(world, (await inUnit(storeOf(world), async (uow) => await uow.sessionFiles.claimIngest(5, limit, lease))).length);
});

steps.step("the last claim took {int} and the file {string} is {string} after {int} tries", async (world: World, count: number, label: string, state: string, tries: number) => {
  expect(taken.get(world)).toBe(count);
  const file = await inUnit(storeOf(world), async (uow) => await uow.sessionFiles.get(idsOf(world).get(label)!));
  expect([file!.ingestState as string, file!.ingestAttempts]).toEqual([state, tries]);
});

steps.step("the file {string} is {word}", async (world: World, label: string, state: string) => {
  if (state === "removed") {
    await inUnit(storeOf(world), async (uow) => await uow.sessionFiles.markDeleted(idsOf(world).get(label)!, new Date(CLAIM_BASE)));
  }
});

steps.step("a search of the tenant's file units ranks {int} of them", async (world: World, expected: number) => {
  const found = await inUnit(storeOf(world), async (uow) =>
    await uow.vectorIndex.nearest({
      vector: [1, 0],
      model: "fake:embed",
      k: 10,
      scanLimit: 100,
      within: {
        kind: "history",
        tenant: "acme",
        ownerKind: VectorOwnerKind.FileUnit,
        visible: createVisibility({ everything: true }),
        candidates: { sessionTypes: null, labels: null, since: null, until: null, timeline: "active", edge: null },
      },
    }),
  );
  expect(found.hits).toHaveLength(expected);
});
