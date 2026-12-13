import { expect } from "bun:test";

import { DOCUMENT_KINDS, VERSION_SOURCES } from "@agent-harness/protocol";
import { newDocumentVersion } from "@agent-harness/sessions/records/index";
import type { DocumentVersion } from "@agent-harness/sessions/records/index";
import { inUnit, race, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { World } from "./World";

// The conformance steps of the document history (`document_versions`, `document_blobs`): what every database must do the same.

const KIND = DOCUMENT_KINDS[0];
const SOURCE = VERSION_SOURCES[0];
const DAY = 86_400_000;

/** A version whose content and hash are its label (`null` content is a tombstone). */
const versionOf = (key: string, label: string, extra: Partial<DocumentVersion> = {}): DocumentVersion =>
  newDocumentVersion({ kind: KIND, key, contentHash: label, source: SOURCE, content: { label }, ...extra });

const render = (rows: readonly { version: number; contentHash: string }[]): string => rows.map((row) => `${row.version}:${row.contentHash}`).join(",");

steps.step("the contents {string} are appended in turn to the history of document {string}", async (world: World, labels: string, key: string) => {
  const store = storeOf(world);
  store.results = [];
  for (const label of labels.split(",")) {
    store.results.push(await inUnit(store, async (uow) => (await uow.documentVersions.append(versionOf(key, label)))?.version ?? "none"));
  }
});

steps.step("the appends answered {string} and the history of {string} newest first is {string}", async (world: World, answers: string, key: string, history: string) => {
  const store = storeOf(world);
  expect(store.results.join(",")).toBe(answers);
  await inUnit(store, async (uow) => expect(render(await uow.documentVersions.list(KIND, key, { limit: 10 }))).toBe(history));
});

steps.step("the page of {string} of {int} versions after version {int} is {string} without content", async (world: World, key: string, limit: number, cursor: number, page: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const rows = await uow.documentVersions.list(KIND, key, { limit, cursor });
    expect(render(rows)).toBe(page);
    for (const row of rows) {
      expect(Object.keys(row)).not.toContain("content");
    }
  });
});

steps.step("both connections append their content to the history of document {string} at the same time, {string} and {string}", async (world: World, key: string, first: string, second: string) => {
  const store = storeOf(world);
  const labels = [first, second];
  store.results = await race(store, async (uow, who) => await uow.documentVersions.append(versionOf(key, labels[who]!)));
  expect(store.results.filter((one) => one instanceof Error)).toEqual([]);
});

steps.step("the history of {string} has {int} consecutive versions and no equal neighbours", async (world: World, key: string, rows: number) => {
  await inUnit(storeOf(world), async (uow) => {
    const found = await uow.documentVersions.list(KIND, key, { limit: 10 });
    expect(found.map((row) => row.version)).toEqual(Array.from({ length: rows }, (_, index) => rows - index));
    found.slice(1).forEach((older, index) => expect(older.contentHash).not.toBe(found[index]!.contentHash));
  });
});

steps.step("{string} is appended to the history of document {string} after a stale read of its latest version", async (world: World, label: string, key: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    const repository = uow.documentVersions;
    const real = repository.latest.bind(repository);
    let reads = 0;
    // the first read sees nothing, as one made before another writer committed version 1
    repository.latest = async (kind, one) => (reads++ === 0 ? null : await real(kind, one));
    const stored = await repository.append(versionOf(key, label));
    store.results = [stored?.version, reads];
  });
});

steps.step("the stale append got version {int} after {int} reads and the history of {string} newest first is {string}", async (world: World, version: number, reads: number, key: string, history: string) => {
  const store = storeOf(world);
  expect(store.results).toEqual([version, reads]);
  await inUnit(store, async (uow) => expect(render(await uow.documentVersions.list(KIND, key, { limit: 10 }))).toBe(history));
});

steps.step("the texts {string} then {string} are put under one blob hash", async (world: World, first: string, second: string) => {
  await inUnit(storeOf(world), async (uow) => {
    await uow.documentVersions.putBlob("blob-hash", first);
    await uow.documentVersions.putBlob("blob-hash", second);
  });
});

steps.step("that blob hash reads back {string} and an unknown hash reads back nothing", async (world: World, text: string) => {
  await inUnit(storeOf(world), async (uow) => expect(await uow.documentVersions.getBlobs(["blob-hash", "unknown-hash"])).toEqual({ "blob-hash": text }));
});

steps.step("old histories are seeded and pruned to keep {int} versions of up to {int} day", async (world: World, keep: number, days: number) => {
  const now = new Date();
  const old = new Date(now.getTime() - 10 * DAY);
  await inUnit(storeOf(world), async (uow) => {
    const port = uow.documentVersions;
    // "old": five old versions, each with a blob of its own; version 4 restored version 2
    for (let number = 1; number <= 5; number += 1) {
      await port.append(
        versionOf("old", `h${number}`, { content: { blob: `b${number}` }, createdAt: old, ...(number === 4 ? { restoredFrom: 2 } : {}) }),
        { [`b${number}`]: `text ${number}` },
      );
    }
    await port.putBlob("orphan", "no version holds it");
    // "gone": deleted long ago; "fresh": deleted just now
    await port.append(versionOf("gone", "g1", { createdAt: old }));
    await port.append(versionOf("gone", "g2", { content: null, createdAt: old }));
    await port.append(versionOf("fresh", "f1", { createdAt: old }));
    await port.append(versionOf("fresh", "f2", { content: null, createdAt: now }));
    await port.prune({ keep, maxAgeMs: days * DAY, now });
  });
});

steps.step("the versions left of {string} are {string} and of {string} are {string} and of {string} are {string}", async (world: World, one: string, ones: string, two: string, twos: string, three: string, threes: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const left = async (key: string): Promise<string> => (await uow.documentVersions.list(KIND, key, { limit: 10 })).map((row) => row.version).join(",");
    expect([await left(one), await left(two), await left(three)]).toEqual([ones, twos, threes]);
  });
});

steps.step("the blobs left are {string}", async (world: World, expected: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const all = ["b1", "b2", "b3", "b4", "b5", "orphan"];
    expect(Object.keys(await uow.documentVersions.getBlobs(all)).sort().join(",")).toBe(expected);
  });
});
