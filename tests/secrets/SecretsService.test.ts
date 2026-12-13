import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createDbSecretProvider, deleteSecret, listSecrets, rotateDataKey, rotateMasterKey, setSecret } from "@agent-harness/plugin-secrets/Db";
import type { SecretsEnv } from "@agent-harness/plugin-secrets/Db";
import { OWNER_ONLY, createVisibility } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";
import { fresh } from "../db/support";

// The management services and the db provider on a real unit: scope rules, write-only results, key rotation, resolution order.

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const root = AiCallerSchema.parse({ id: "root" });
const boss = AiCallerSchema.parse({ id: "boss" });
const KEY = "11".repeat(32);
const OTHER_KEY = "22".repeat(32);

/** `root` administers every tenant, `boss` only acme; everyone else is owner-only. */
const policy: IAccessPolicy = Object.assign(Object.create(OWNER_ONLY) as IAccessPolicy, {
  visibility: (caller: { id: string }) =>
    caller.id === "root" ? createVisibility({ everything: true }) : caller.id === "boss" ? createVisibility({ everything: true, tenant: "acme" }) : OWNER_ONLY.visibility(caller as never),
});

function world(master: string | null = KEY) {
  const { uow, clock } = fresh();
  const env: SecretsEnv = { uow, clock, access: policy };
  const deps = { masterKey: async () => master ?? undefined };
  const provider = createDbSecretProvider({
    withUnit: async (work) => {
      const result = await work(uow);
      await uow.commit();
      return result;
    },
    masterKey: deps.masterKey,
    clock,
  });
  const set = async (actor: typeof ann, scope: "tenant" | "user", name: string, value: string, tenant = "acme") => {
    const done = await setSecret(env, deps, { actor, scope, name, value, tenant });
    await uow.commit();
    return done;
  };
  const resolve = async (path: string, callerId: string | null, tenant = "acme") => await provider.resolve(parseSecretRef(`secret:db:${path}`)!, { tenant, callerId });
  return { uow, clock, env, deps, provider, set, resolve };
}

describe("who may set what", () => {
  test.each([
    ["an administrator sets the tenant scope", boss, "tenant", "acme", true],
    ["a deployment administrator sets the tenant scope", root, "tenant", "acme", true],
    ["a member cannot set the tenant scope", ann, "tenant", "acme", false],
    ["an administrator of another tenant cannot", boss, "tenant", "other", false],
    ["anyone sets their own user scope", ann, "user", "acme", true],
  ] as const)("%s", async (_what, actor, scope, tenant, ok) => {
    const { set } = world();
    const result = set(actor, scope, "key", "sk-1", tenant);
    if (ok) {
      expect(await result).toMatchObject({ scope, name: "key" });
    } else {
      await expect(result).rejects.toMatchObject({ code: "forbidden_scope" });
    }
  });

  test("a user secret is the actor's own: another user sees and resolves nothing of it, another tenant neither", async () => {
    const { set, env, resolve } = world();
    await set(ann, "user", "key", "ann-value");
    expect(await listSecrets(env, { actor: bob, scope: "user", tenant: "acme" })).toEqual([]);
    expect(await resolve("key", "bob")).toBeNull();
    expect(await resolve("key", "ann", "other")).toBeNull();
    expect(await resolve("key", "ann")).toBe("ann-value");
  });

  test("a member lists no tenant scope; an administrator lists names and metadata", async () => {
    const { set, env } = world();
    await set(boss, "tenant", "shared", "t-value");
    await expect(listSecrets(env, { actor: ann, scope: "tenant", tenant: "acme" })).rejects.toMatchObject({ code: "forbidden_scope" });
    expect(await listSecrets(env, { actor: boss, scope: "tenant", tenant: "acme" })).toEqual([
      { scope: "tenant", name: "shared", createdAt: expect.any(Date), rotatedAt: null, lastUsedAt: null },
    ]);
  });

  test.each([
    ["a name with a slash", "a/b", "v"],
    ["a name with a space", "a b", "v"],
    ["an empty name", "", "v"],
    ["an empty value", "ok", ""],
    ["a value over 16 KB", "ok", "x".repeat(16 * 1024 + 1)],
  ])("%s is refused", async (_what, name, value) => {
    const { set } = world();
    await expect(set(ann, "user", name, value)).rejects.toMatchObject({ code: "invalid_request" });
  });

  test("a value of exactly 16 KB is kept", async () => {
    const { set, resolve } = world();
    await set(ann, "user", "big", "x".repeat(16 * 1024));
    expect((await resolve("big", "ann"))?.length).toBe(16 * 1024);
  });
});

describe("writing, replacing, deleting", () => {
  test("the first set makes the tenant's data key, a second value records rotated_at, a delete removes it", async () => {
    const { set, uow, clock, env, resolve } = world();
    const first = await set(ann, "user", "key", "one");
    expect(first.rotatedAt).toBeNull();
    expect((await uow.secretKeys.list("acme")).map((row) => row.keyVersion)).toEqual([1]);
    clock.advance(120);
    const second = await set(ann, "user", "key", "two");
    expect(second.rotatedAt?.getTime()).toBe(clock.now().getTime());
    expect(second.createdAt).toEqual(first.createdAt);
    expect(await resolve("key", "ann")).toBe("two");
    await deleteSecret(env, { actor: ann, scope: "user", name: "key", tenant: "acme" });
    await uow.commit();
    expect(await resolve("key", "ann")).toBeNull();
    await expect(deleteSecret(env, { actor: ann, scope: "user", name: "key", tenant: "acme" })).rejects.toMatchObject({ code: "secret_not_found" });
  });
});

describe("what is stored and what is returned", () => {
  test("no result and no stored row contains the value or the master key", async () => {
    const { set, uow, env } = world();
    const value = "sk-very-secret-value-42";
    const results = [await set(ann, "user", "k1", value), await set(boss, "tenant", "k2", value)];
    results.push(...(await listSecrets(env, { actor: ann, scope: "user", tenant: "acme" })), ...(await listSecrets(env, { actor: boss, scope: "tenant", tenant: "acme" })));
    const rows = [...(await uow.secrets.listByTenant("acme")), ...(await uow.secretKeys.listAll())];
    const raws = [await uow.secrets.getForUse({ tenant: "acme", scope: "user", ownerId: "ann", name: "k1" }), ...(await uow.secretKeys.listAll())];
    for (const dump of [JSON.stringify(results), JSON.stringify(rows), JSON.stringify(raws)]) {
      expect(dump).not.toContain(value);
      expect(dump).not.toContain(KEY);
      expect(dump).not.toContain(Buffer.from(KEY, "hex").toString("base64"));
    }
  });
});

describe("the provider", () => {
  test.each([
    ["a bare name finds the caller's own first", "key", "ann", "user-value"],
    ["a bare name falls back to the tenant's", "key", "bob", "tenant-value"],
    ["a bare name without a caller is the tenant's", "key", null, "tenant-value"],
    ["tenant/name is the tenant's even for the owner of a user secret", "tenant/key", "ann", "tenant-value"],
    ["user/name is the caller's own", "user/key", "ann", "user-value"],
    ["user/name for a caller with none is nothing", "user/key", "bob", null],
    ["user/name without a caller is nothing", "user/key", null, null],
    ["a name nobody set is nothing", "missing", "ann", null],
  ])("%s", async (_what, path, callerId, expected) => {
    const { set, resolve } = world();
    await set(boss, "tenant", "key", "tenant-value");
    await set(ann, "user", "key", "user-value");
    expect(await resolve(path, callerId)).toBe(expected);
  });

  test("a path that is not a name is a bad reference", async () => {
    const { resolve } = world();
    await expect(resolve("a/b/c", "ann")).rejects.toMatchObject({ code: "bad_secret_reference" });
    await expect(resolve("other/key", "ann")).rejects.toMatchObject({ code: "bad_secret_reference" });
  });

  test("last_used_at is written at most once a minute", async () => {
    const { set, resolve, clock, env } = world();
    await set(ann, "user", "key", "v");
    const used = async () => (await listSecrets(env, { actor: ann, scope: "user", tenant: "acme" }))[0]?.lastUsedAt?.getTime();
    await resolve("key", "ann");
    const first = await used();
    expect(first).toBe(clock.now().getTime());
    clock.advance(30);
    await resolve("key", "ann");
    expect(await used()).toBe(first);
    clock.advance(31);
    await resolve("key", "ann");
    expect(await used()).toBe(clock.now().getTime());
  });

  test("a row copied to another tenant does not decrypt", async () => {
    const { set, uow, resolve } = world();
    await set(ann, "user", "key", "v");
    const row = (await uow.secrets.getForUse({ tenant: "acme", scope: "user", ownerId: "ann", name: "key" }))!;
    await set(bob, "user", "other", "w", "elsewhere");
    await uow.secrets.add({ ...row, id: "copy", tenant: "elsewhere", ownerId: "ann", keyVersion: 1 });
    await uow.commit();
    await expect(resolve("key", "ann", "elsewhere")).rejects.toMatchObject({ code: "secret_store_unavailable" });
  });
});

describe("without a usable master key", () => {
  test.each([
    ["missing", null],
    ["malformed", "not-a-key"],
  ])("%s: every operation refuses with secret_store_unavailable and nothing is stored", async (_what, master) => {
    const { set, uow, env, deps, resolve } = world(master);
    await expect(set(ann, "user", "key", "v")).rejects.toMatchObject({ code: "secret_store_unavailable" });
    await expect(resolve("key", "ann")).rejects.toMatchObject({ code: "secret_store_unavailable" });
    await expect(rotateDataKey(env, deps, { actor: boss, tenant: "acme" })).rejects.toMatchObject({ code: "secret_store_unavailable" });
    await expect(rotateMasterKey(env, deps, { actor: root, tenant: "acme", newKey: OTHER_KEY })).rejects.toMatchObject({ code: "secret_store_unavailable" });
    expect(await uow.secrets.listByTenant("acme")).toEqual([]);
    expect(await uow.secretKeys.listAll()).toEqual([]);
  });
});

describe("rotation", () => {
  test("the master key: data keys are re-wrapped, the old key stops working, secrets stay readable", async () => {
    const { set, uow, env, deps, resolve, clock } = world();
    await set(ann, "user", "key", "v1");
    await set(ann, "user", "key", "v2", "elsewhere");
    const before = await uow.secretKeys.listAll();
    expect(await rotateMasterKey(env, deps, { actor: root, tenant: "acme", newKey: OTHER_KEY })).toEqual({ rewrapped: 2 });
    await uow.commit();
    const after = await uow.secretKeys.listAll();
    expect(after.map((row) => row.wrappedKey)).not.toEqual(before.map((row) => row.wrappedKey));
    const next = createDbSecretProvider({ withUnit: async (work) => await work(uow), masterKey: async () => OTHER_KEY, clock });
    expect(await next.resolve(parseSecretRef("secret:db:key")!, { tenant: "acme", callerId: "ann" })).toBe("v1");
    await expect(resolve("key", "ann")).rejects.toMatchObject({ code: "secret_store_unavailable" });
  });

  test("the master key: a tenant-bound administrator and a member are refused; a wrong old key changes nothing", async () => {
    const { set, env, deps, uow } = world();
    await set(ann, "user", "key", "v1");
    for (const actor of [boss, ann]) {
      await expect(rotateMasterKey(env, deps, { actor, tenant: "acme", newKey: OTHER_KEY })).rejects.toMatchObject({ code: "forbidden_scope" });
    }
    await expect(rotateMasterKey(env, deps, { actor: root, tenant: "acme", oldKey: OTHER_KEY, newKey: OTHER_KEY })).rejects.toMatchObject({ code: "secret_store_unavailable" });
    expect((await uow.secretKeys.listAll()).length).toBe(1);
  });

  test("the data key: a new version re-encrypts the tenant's secrets, retires the old one, leaves other tenants alone", async () => {
    const { set, uow, env, deps, resolve } = world();
    await set(ann, "user", "a", "va");
    await set(boss, "tenant", "b", "vb");
    await set(bob, "user", "c", "vc", "elsewhere");
    const old = await uow.secrets.getForUse({ tenant: "acme", scope: "user", ownerId: "ann", name: "a" });
    expect(await rotateDataKey(env, deps, { actor: ann, tenant: "acme" }).catch((error: { code: string }) => error.code)).toBe("forbidden_scope");
    expect(await rotateDataKey(env, deps, { actor: boss, tenant: "acme" })).toEqual({ keyVersion: 2, reencrypted: 2 });
    await uow.commit();
    const now = (await uow.secrets.getForUse({ tenant: "acme", scope: "user", ownerId: "ann", name: "a" }))!;
    expect(now).toMatchObject({ keyVersion: 2, rotatedAt: null });
    expect(now.ciphertext).not.toBe(old!.ciphertext);
    expect(now.nonce).not.toBe(old!.nonce);
    expect((await uow.secretKeys.list("acme")).map((row) => [row.keyVersion, row.retiredAt !== null])).toEqual([[1, true], [2, false]]);
    expect((await uow.secretKeys.list("elsewhere")).map((row) => row.keyVersion)).toEqual([1]);
    expect([await resolve("a", "ann"), await resolve("tenant/b", null), await resolve("c", "bob", "elsewhere")]).toEqual(["va", "vb", "vc"]);
    expect(await rotateDataKey(env, deps, { actor: boss, tenant: "acme" })).toEqual({ keyVersion: 3, reencrypted: 2 });
    await set(ann, "user", "d", "vd");
    expect((await uow.secrets.getForUse({ tenant: "acme", scope: "user", ownerId: "ann", name: "d" }))?.keyVersion).toBe(3);
  });
});
