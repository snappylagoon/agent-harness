import { describe, expect, test } from "bun:test";

import { importAesKey, keyAad, open, seal, secretAad } from "@agent-harness/plugin-secrets/crypto/Aead";
import { unwrapDataKeyBytes, wrapDataKey } from "@agent-harness/plugin-secrets/crypto/DataKeys";
import { b64, fromB64, keyBytes, utf8 } from "@agent-harness/plugin-secrets/crypto/Encoding";
import { loadMasterKey } from "@agent-harness/plugin-secrets/crypto/MasterKey";
import { MASTER_KEY_REFERENCE, defaultMasterKey } from "@agent-harness/plugin-secrets/Db";

// The AES-256-GCM layer on its own: round trip, tamper, binding, nonces, key wrapping and the master key's forms.

const raw = (fill: number): Uint8Array<ArrayBuffer> => new Uint8Array(32).fill(fill);
const aad = secretAad("acme", "user", "ann", "key", 1);

describe("sealing a value", () => {
  test("round trip", async () => {
    const key = await importAesKey(raw(1));
    const sealed = await seal(key, utf8("sk-live-123"), aad);
    expect(new TextDecoder().decode(await open(key, sealed, aad))).toBe("sk-live-123");
    expect(sealed.ciphertext).not.toContain("sk-live");
  });

  test("a flipped ciphertext bit fails", async () => {
    const key = await importAesKey(raw(1));
    const sealed = await seal(key, utf8("sk-live-123"), aad);
    const bytes = fromB64(sealed.ciphertext);
    bytes[0] = (bytes[0] as number) ^ 1;
    await expect(open(key, { ...sealed, ciphertext: b64(bytes) }, aad)).rejects.toMatchObject({ code: "secret_store_unavailable" });
  });

  test.each([
    ["tenant", secretAad("other", "user", "ann", "key", 1)],
    ["scope", secretAad("acme", "tenant", "ann", "key", 1)],
    ["owner", secretAad("acme", "user", "bob", "key", 1)],
    ["name", secretAad("acme", "user", "ann", "other", 1)],
    ["key version", secretAad("acme", "user", "ann", "key", 2)],
  ])("a row moved to another %s does not decrypt", async (_what, moved) => {
    const key = await importAesKey(raw(1));
    const sealed = await seal(key, utf8("v"), aad);
    await expect(open(key, sealed, moved)).rejects.toMatchObject({ code: "secret_store_unavailable" });
  });

  test("a nonce is never reused", async () => {
    const key = await importAesKey(raw(1));
    const nonces = new Set<string>();
    for (let i = 0; i < 2000; i += 1) {
      nonces.add((await seal(key, utf8("v"), aad)).nonce);
    }
    expect(nonces.size).toBe(2000);
    expect(fromB64([...nonces][0] as string).byteLength).toBe(12);
  });
});

describe("wrapping a data key", () => {
  test("wrap and unwrap, bound to the tenant and version", async () => {
    const master = await importAesKey(raw(9));
    const wrapped = await wrapDataKey(master, "acme", 1, raw(5));
    const row = { tenant: "acme", keyVersion: 1, ...wrapped, createdAt: null, retiredAt: null };
    expect(await unwrapDataKeyBytes(master, row)).toEqual(raw(5));
    for (const moved of [{ ...row, tenant: "other" }, { ...row, keyVersion: 2 }]) {
      await expect(unwrapDataKeyBytes(master, moved)).rejects.toMatchObject({ code: "secret_store_unavailable" });
    }
    expect(keyAad("acme", 1)).toBe("acme|1");
  });
});

describe("the master key", () => {
  const good = Buffer.from(raw(7)).toString("hex");

  test.each([
    ["hex", good],
    ["base64", b64(raw(7))],
    ["base64url", b64(raw(7)).replaceAll("+", "-").replaceAll("/", "_")],
    ["bytes", raw(7)],
  ])("%s is accepted", (_form, material) => {
    expect(keyBytes(material, "master key")).toEqual(raw(7));
  });

  test.each([
    ["missing", undefined],
    ["empty", ""],
    ["short hex", "ab".repeat(16)],
    ["31 bytes", b64(new Uint8Array(31))],
    ["33 bytes", b64(new Uint8Array(33))],
    ["not a key", "not a key!"],
  ])("%s refuses with secret_store_unavailable and never echoes it", async (_what, material) => {
    await expect(loadMasterKey(async () => material)).rejects.toMatchObject({ code: "secret_store_unavailable" });
    await loadMasterKey(async () => material).catch((error: Error) => expect(error.message).not.toContain(String(material || "\u0000")));
  });

  test("a master key function that throws refuses the same way", async () => {
    await expect(loadMasterKey(async () => { throw new Error("vault down: s3cret"); })).rejects.toMatchObject({ code: "secret_store_unavailable", message: expect.not.stringContaining("s3cret") });
  });

  test("the default reads the secret store's env reference, else the variable", async () => {
    const asked: string[] = [];
    const store = { tryResolve: async (ref: unknown) => (asked.push(String(ref)), good) };
    expect(await defaultMasterKey(store)()).toBe(good);
    expect(asked).toEqual([MASTER_KEY_REFERENCE]);
    expect(await defaultMasterKey(undefined, { AGENT_HARNESS_MASTER_KEY: good })()).toBe(good);
    expect(await defaultMasterKey(undefined, {})()).toBeUndefined();
    const broken = { tryResolve: async () => { throw new Error("x"); } };
    await expect(defaultMasterKey(broken)()).rejects.toMatchObject({ code: "secret_store_unavailable" });
  });
});
