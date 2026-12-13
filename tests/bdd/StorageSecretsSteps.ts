import { expect } from "bun:test";

import { newSecretKeyRow, newSecretRow } from "@agent-harness/sessions/records/index";
import type { SecretMeta, SecretRow } from "@agent-harness/sessions/records/index";
import { inUnit, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { World } from "./World";

// The conformance steps of the encrypted secret store's tables: what every database must do the same. A secret is written
// `tenant/scope/owner/name`; its ciphertext is a made-up string (the rows are opaque to the repository).

const at = (minute: number): Date => new Date(Date.UTC(2026, 0, 1, 12, minute));

function rowOf(path: string): SecretRow {
  const [tenant, scope, ownerId, name] = path.split("/") as [string, "tenant" | "user", string, string];
  return newSecretRow({ tenant, scope, ownerId, name, ciphertext: `ct-${path}`, nonce: `n-${path}`, keyVersion: 1, createdBy: ownerId });
}

const keyOf = (row: Pick<SecretRow, "tenant" | "scope" | "ownerId" | "name">) => ({ tenant: row.tenant, scope: row.scope, ownerId: row.ownerId, name: row.name });
const hasNoValue = (metas: readonly SecretMeta[]): boolean => metas.every((meta) => !("ciphertext" in meta) && !("nonce" in meta));

steps.step("the secret {string} is stored", async (world: World, path: string) => {
  await inUnit(storeOf(world), async (uow) => await uow.secrets.add(rowOf(path)));
});

steps.step("these secrets are stored:", async (world: World, rows: string[][]) => {
  await inUnit(storeOf(world), async (uow) => {
    for (const [path] of rows.slice(1) as [string][]) {
      await uow.secrets.add(rowOf(path));
    }
  });
});

steps.step("the secret {string} is stored and reads back as it was", async (world: World, path: string) => {
  const store = storeOf(world);
  const written = rowOf(path);
  await inUnit(store, async (uow) => await uow.secrets.add(written));
  const read = await inUnit(store, async (uow) => await uow.secrets.getForUse(keyOf(written)));
  expect(read).toEqual({ ...written, createdAt: written.createdAt });
  expect(written.createdAt).toBeInstanceOf(Date);
  const found = await inUnit(store, async (uow) => await uow.secrets.find(keyOf(written)));
  expect(found).toMatchObject({ id: written.id, name: written.name, keyVersion: 1 });
  expect(hasNoValue([found!])).toBe(true);
  expect(await inUnit(store, async (uow) => await uow.secrets.getForUse({ ...keyOf(written), name: "none" }))).toBeNull();
});

steps.step("storing the secret {string} is {string}", async (world: World, path: string, outcome: string) => {
  const store = storeOf(world);
  const stored = await inUnit(store, async (uow) => await uow.secrets.add(rowOf(path))).then(
    () => "accepted",
    () => "refused",
  );
  expect(stored).toBe(outcome);
});

steps.step("the secrets of {string} are {string} and carry no value", async (world: World, owner: string, names: string) => {
  const [tenant, scope, ownerId] = owner.split("/") as [string, "tenant" | "user", string];
  const listed = await inUnit(storeOf(world), async (uow) => await uow.secrets.list(tenant, scope, ownerId));
  expect(listed.map((meta) => meta.name).join(",")).toBe(names);
  expect(hasNoValue(listed)).toBe(true);
});

steps.step("the secrets of the tenant {string} are {string} and carry no value", async (world: World, tenant: string, names: string) => {
  const listed = await inUnit(storeOf(world), async (uow) => await uow.secrets.listByTenant(tenant));
  expect(listed.map((meta) => meta.name).join(",")).toBe(names);
  expect(hasNoValue(listed)).toBe(true);
});

steps.step("replacing the secret {string} as tenant {string} changes nothing", async (world: World, path: string, tenant: string) => {
  const store = storeOf(world);
  const row = (await inUnit(store, async (uow) => await uow.secrets.getForUse(keyOf(rowOf(path)))))!;
  expect(await inUnit(store, async (uow) => await uow.secrets.replace(tenant, row.id, { ciphertext: "x", nonce: "y", keyVersion: 2, rotatedAt: at(5) }))).toBe(false);
  expect(await inUnit(store, async (uow) => await uow.secrets.getForUse(keyOf(row)))).toEqual(row);
});

steps.step("replacing the secret {string} as tenant {string} changes its value and records the change", async (world: World, path: string, tenant: string) => {
  const store = storeOf(world);
  const row = (await inUnit(store, async (uow) => await uow.secrets.getForUse(keyOf(rowOf(path)))))!;
  expect(await inUnit(store, async (uow) => await uow.secrets.replace(tenant, row.id, { ciphertext: "x", nonce: "y", keyVersion: 2, rotatedAt: at(5) }))).toBe(true);
  const read = (await inUnit(store, async (uow) => await uow.secrets.getForUse(keyOf(row))))!;
  expect(read).toMatchObject({ id: row.id, ciphertext: "x", nonce: "y", keyVersion: 2, createdAt: row.createdAt });
  expect(read.rotatedAt?.getTime()).toBe(at(5).getTime());
  await inUnit(store, async (uow) => await uow.secrets.touch(tenant, row.id, at(6)));
  expect((await inUnit(store, async (uow) => await uow.secrets.find(keyOf(row))))?.lastUsedAt?.getTime()).toBe(at(6).getTime());
});

steps.step("deleting the secret {string} removes it", async (world: World, path: string) => {
  const store = storeOf(world);
  const key = keyOf(rowOf(path));
  expect(await inUnit(store, async (uow) => await uow.secrets.delete({ ...key, tenant: "other" }))).toBe(false);
  expect(await inUnit(store, async (uow) => await uow.secrets.delete(key))).toBe(true);
  expect(await inUnit(store, async (uow) => await uow.secrets.find(key))).toBeNull();
});

steps.step("the data keys of {string} are made, listed and retired as the port says", async (world: World, tenant: string) => {
  const store = storeOf(world);
  const key = (keyVersion: number, tenantId = tenant) => newSecretKeyRow({ tenant: tenantId, keyVersion, wrappedKey: `wk-${keyVersion}`, nonce: `n-${keyVersion}` });
  await inUnit(store, async (uow) => {
    await uow.secretKeys.ensure(key(1));
    await uow.secretKeys.ensure(key(2));
    await uow.secretKeys.ensure(key(1, "other"));
  });
  // a second writer of a version that exists gets the stored row, not its own
  const again = await inUnit(store, async (uow) => await uow.secretKeys.ensure({ ...key(1), wrappedKey: "other-wk" }));
  expect(again.wrappedKey).toBe("wk-1");
  expect(again.createdAt).toBeInstanceOf(Date);
  expect((await inUnit(store, async (uow) => await uow.secretKeys.list(tenant))).map((row) => row.keyVersion)).toEqual([1, 2]);
  expect((await inUnit(store, async (uow) => await uow.secretKeys.listAll())).map((row) => `${row.tenant}/${row.keyVersion}`)).toEqual([`${tenant}/1`, `${tenant}/2`, "other/1"]);
  expect((await inUnit(store, async (uow) => await uow.secretKeys.current(tenant)))?.keyVersion).toBe(2);
  await inUnit(store, async (uow) => await uow.secretKeys.rewrap(tenant, 2, "wk-new", "n-new"));
  expect(await inUnit(store, async (uow) => await uow.secretKeys.get(tenant, 2))).toMatchObject({ wrappedKey: "wk-new", nonce: "n-new" });
  await inUnit(store, async (uow) => await uow.secretKeys.retire(tenant, 2, at(7)));
  expect((await inUnit(store, async (uow) => await uow.secretKeys.current(tenant)))?.keyVersion).toBe(1);
  expect((await inUnit(store, async (uow) => await uow.secretKeys.get(tenant, 2)))?.retiredAt?.getTime()).toBe(at(7).getTime());
  expect(await inUnit(store, async (uow) => await uow.secretKeys.get(tenant, 9))).toBeNull();
});
