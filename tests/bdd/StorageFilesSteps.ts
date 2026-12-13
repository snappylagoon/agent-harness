import { expect } from "bun:test";

import { newSessionFile } from "@agent-harness/sessions/records/index";
import type { SessionFile, SessionFileBlob } from "@agent-harness/sessions/records/index";
import { inUnit, seed, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { World } from "./World";

// The conformance steps of the attachment metadata (`session_files`): what every database must do the same. The sessions are the
// ones `a pending turn is committed` seeds (the first) and `a second session of the first one's tenant is committed`.

type Files = { second: string | null; ids: Map<string, string>; returned: SessionFileBlob[] };

const worlds = new WeakMap<World, Files>();
const BASE = Date.UTC(2026, 0, 1);

function filesOf(world: World): Files {
  let files = worlds.get(world);
  if (files === undefined) {
    files = { second: null, ids: new Map(), returned: [] };
    worlds.set(world, files);
  }
  return files;
}

/** A hash is one hex digit in a table, repeated to the 64 a `sha256` has. */
const sha = (digit: string): string => digit.repeat(64);
const blobOf = (tenant: string, digit: string): SessionFileBlob => ({ tenant, sha256: sha(digit), storeKey: `${tenant}/${sha(digit)}` });
const body = (rows: string[][]): string[][] => rows.slice(1);

steps.step("a second session of the first one's tenant is committed", async (world: World) => {
  const store = storeOf(world);
  const { session } = await inUnit(store, async (uow) => await seed(uow, store));
  filesOf(world).second = session.id;
});

/** Rows `label | session | tenant | hash | state | order`: the session is 1 or 2, the state live or deleted, the order is the minute it was created. */
steps.step("these files are stored:", async (world: World, rows: string[][]) => {
  const store = storeOf(world);
  const files = filesOf(world);
  await inUnit(store, async (uow) => {
    for (const [label, session, tenant, digit, state, order] of body(rows) as [string, string, string, string, string, string][]) {
      const file = newSessionFile({
        sessionId: session === "1" ? store.session!.id : files.second!,
        tenant,
        name: `${label}.txt`,
        mediaType: "text/plain",
        bytes: 3,
        sha256: sha(digit),
        storeKey: blobOf(tenant, digit).storeKey,
        createdBy: "ann",
        createdAt: new Date(BASE + Number(order) * 60_000),
      });
      await uow.sessionFiles.add(file);
      if (state === "deleted") {
        await uow.sessionFiles.markDeleted(file.id, new Date(BASE + 3_600_000));
      }
      files.ids.set(label, file.id);
    }
  });
});

const idOf = (world: World, label: string): string => filesOf(world).ids.get(label)!;

steps.step("the file {string} is stored and reads back as it was", async (world: World, label: string) => {
  const store = storeOf(world);
  const written: SessionFile = newSessionFile({
    sessionId: store.session!.id,
    tenant: "acme",
    name: "notes é.txt",
    mediaType: "text/plain",
    bytes: 12,
    sha256: sha("a"),
    storeKey: blobOf("acme", "a").storeKey,
    createdBy: "ann",
  });
  await inUnit(store, async (uow) => await uow.sessionFiles.add(written));
  filesOf(world).ids.set(label, written.id);
  const read = await inUnit(store, async (uow) => await uow.sessionFiles.get(written.id));
  expect(read).toEqual({ ...written, createdAt: written.createdAt });
  expect(written.createdAt).toBeInstanceOf(Date);
  expect(await inUnit(store, async (uow) => await uow.sessionFiles.get("no-such-file"))).toBeNull();
});

steps.step("the first session lists {string} files: {string}", async (world: World, include: string, expected: string) => {
  const store = storeOf(world);
  const listed = await inUnit(store, async (uow) => await uow.sessionFiles.listBySession(store.session!.id, { includeDeleted: include === "with removed" }));
  expect(listed.map((file) => file.name.replace(".txt", "")).join(",")).toBe(expected);
});

steps.step("the first session counts {int} files", async (world: World, expected: number) => {
  const store = storeOf(world);
  expect(await inUnit(store, async (uow) => await uow.sessionFiles.countBySession(store.session!.id))).toBe(expected);
});

steps.step("the file {string} is given the message {string}", async (world: World, label: string, messageId: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => await uow.sessionFiles.setMessage(idOf(world, label), messageId));
  const read = await inUnit(store, async (uow) => await uow.sessionFiles.get(idOf(world, label)));
  expect(read?.messageId).toBe(messageId);
});

steps.step("the blob {string} of tenant {string} has {int} live references", async (world: World, digit: string, tenant: string, expected: number) => {
  const store = storeOf(world);
  expect(await inUnit(store, async (uow) => await uow.sessionFiles.countRefs(tenant, sha(digit)))).toBe(expected);
});

steps.step("the files of the first session are deleted", async (world: World) => {
  const store = storeOf(world);
  filesOf(world).returned = await inUnit(store, async (uow) => await uow.sessionFiles.deleteForSession(store.session!.id));
});

steps.step("the blob {string} of tenant {string} is purged", async (world: World, digit: string, tenant: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => await uow.sessionFiles.purgeByBlob(tenant, blobOf(tenant, digit).storeKey));
});

steps.step("the first session is deleted", async (world: World) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => await uow.sessions.delete(store.session!.id));
});

steps.step("the blobs returned are:", (world: World, rows: string[][]) => {
  const expected = body(rows).map(([tenant, digit]) => blobOf(tenant!, digit!));
  expect(sorted(filesOf(world).returned)).toEqual(sorted(expected));
});

steps.step("the rows left are {string}", async (world: World, labels: string) => {
  const store = storeOf(world);
  const files = filesOf(world);
  const left = await inUnit(store, async (uow) => {
    const found: string[] = [];
    for (const [label, id] of files.ids) {
      if ((await uow.sessionFiles.get(id)) !== null) {
        found.push(label);
      }
    }
    return found;
  });
  expect(left.join(",")).toBe(labels);
});

steps.step("the collector is offered at most {int} unreferenced blobs and these are the ones:", async (world: World, limit: number, rows: string[][]) => {
  const store = storeOf(world);
  const offered = await inUnit(store, async (uow) => await uow.sessionFiles.unreferenced(limit));
  expect(sorted(offered)).toEqual(sorted(body(rows).map(([tenant, digit]) => blobOf(tenant!, digit!))));
});

steps.step("the collector asked for {int} unreferenced blob is offered {int}", async (world: World, limit: number, expected: number) => {
  const store = storeOf(world);
  expect(await inUnit(store, async (uow) => (await uow.sessionFiles.unreferenced(limit)).length)).toBe(expected);
});

function sorted(blobs: readonly SessionFileBlob[]): SessionFileBlob[] {
  return [...blobs].sort((a, b) => `${a.tenant}${a.sha256}`.localeCompare(`${b.tenant}${b.sha256}`));
}
