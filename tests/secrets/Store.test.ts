import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import {
  EnvSecretProvider,
  FileSecretProvider,
  MAX_SECRET_FILE_BYTES,
  SecretStore,
  createSecretStore,
  plaintextRefusedMessage,
  resolveSecretField,
  scanRows,
  secretRef,
} from "@agent-harness/plugin-secrets";
import type { SecretError, ISecretProvider } from "@agent-harness/sessions/secrets/SecretStore";
import { parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";

const scope = { tenant: "acme", callerId: null };
const KEY = "sk-live-abcdef123456";
const dir = mkdtempSync(join(tmpdir(), "secrets-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function failure(work: Promise<unknown>): Promise<SecretError> {
  try {
    await work;
  } catch (error) {
    return error as SecretError;
  }
  throw new Error("expected a SecretError");
}

describe("parseSecretRef", () => {
  test.each([
    ["secret:env:OPENAI_API_KEY", "env", "OPENAI_API_KEY"],
    ["secret:file:/run/secrets/key", "file", "/run/secrets/key"],
    ["secret:file:C:\\keys\\openai.txt", "file", "C:\\keys\\openai.txt"],
    ["secret:db:openai", "db", "openai"],
    ["secret:keychain:service/account", "keychain", "service/account"],
    ["  secret:aws-sm:prod/key  ", "aws-sm", "prod/key"],
  ])("%s", (value, scheme, path) => {
    expect(parseSecretRef(value)).toMatchObject({ scheme, path });
  });

  test.each([["sk-live-abc"], [""], ["secret:"], ["secret:env"], ["secret:env:"], ["secret::NAME"], ["Secret:env:NAME"], ["secret:1env:NAME"], ["env:NAME"]])(
    "%p is not a reference",
    (value) => {
      expect(parseSecretRef(value)).toBeNull();
    },
  );
});

describe("the providers", () => {
  const env = new EnvSecretProvider({ SET: KEY, EMPTY: "" });
  test.each([
    ["set", "SET", KEY],
    ["unset", "UNSET", null],
    ["empty", "EMPTY", null],
  ])("env, %s", async (_name, name, expected) => {
    expect(await env.resolve(parseSecretRef(`secret:env:${name}`)!, scope)).toBe(expected);
  });

  const file = new FileSecretProvider();
  const at = (path: string) => parseSecretRef(`secret:file:${path}`)!;
  const keyFile = join(dir, "key.txt");
  writeFileSync(keyFile, `  ${KEY}\n`);
  writeFileSync(join(dir, "blank.txt"), "\n");
  writeFileSync(join(dir, "big.txt"), "x".repeat(MAX_SECRET_FILE_BYTES + 1));
  mkdirSync(join(dir, "folder"));

  test("file reads and trims, from an absolute path in the OS's own form", async () => {
    expect(await file.resolve(at(keyFile), scope)).toBe(KEY);
  });

  test.each([
    ["a missing file names nothing", join(dir, "missing.txt"), null],
    ["a blank file names nothing", join(dir, "blank.txt"), null],
  ])("file: %s", async (_name, path, expected) => {
    expect(await file.resolve(at(path), scope)).toBe(expected);
  });

  test.each([
    ["a directory", join(dir, "folder")],
    ["a file over 64 KB", join(dir, "big.txt")],
    ["a relative path", "keys/key.txt"],
  ])("file refuses %s", async (_name, path) => {
    expect((await failure(file.resolve(at(path), scope))).code).toBe(AiErrorCode.BadSecretReference);
  });
});

describe("the store", () => {
  const store = createSecretStore({ env: { SET: KEY, SHORT: "abc" } });

  test("resolves, registers the value with its redactor under the reference name, and lists its schemes", async () => {
    expect(await store.resolve("secret:env:SET", scope)).toBe(KEY);
    expect(store.redactor.scrub(`k=${KEY}`)).toBe("k=[secret:env:SET]");
    expect(store.schemes()).toEqual(["env", "file"]);
  });

  test("a value too short to scrub is returned and not registered", async () => {
    expect(await store.resolve("secret:env:SHORT", scope)).toBe("abc");
    expect(store.redactor.scrub("abc")).toBe("abc");
  });

  test("tryResolve gives null, resolve says secret_not_found naming the reference", async () => {
    expect(await store.tryResolve("secret:env:NOPE", scope)).toBeNull();
    const error = await failure(store.resolve("secret:env:NOPE", scope));
    expect([error.code, error.message]).toEqual([AiErrorCode.SecretNotFound, "secret:env:NOPE: no such secret"]);
  });

  test.each([
    ["an unknown scheme", "secret:vault:x", AiErrorCode.SecretStoreUnavailable],
    ["a plain value", `plain-${KEY}`, AiErrorCode.BadSecretReference],
  ])("%s", async (_name, ref, code) => {
    const error = await failure(store.resolve(ref, scope));
    expect(error.code).toBe(code);
    expect(error.message).not.toContain(KEY);
  });

  test("a provider that throws is a store_unavailable that does not carry its message", async () => {
    const broken: ISecretProvider = {
      scheme: "db",
      resolve: async () => {
        throw new Error(`boom ${KEY}`);
      },
    };
    const error = await failure(new SecretStore({ providers: [broken] }).resolve("secret:db:x", scope));
    expect([error.code, error.message.includes(KEY)]).toEqual([AiErrorCode.SecretStoreUnavailable, false]);
  });

  test("addProvider adds a scheme, refuses a second for it, and replaces on request", async () => {
    const mine = new SecretStore();
    const first: ISecretProvider = { scheme: "db", resolve: async (ref, given) => `${given.tenant}/${ref.path}-value-1` };
    mine.addProvider(first);
    expect(mine.schemes()).toEqual(["db"]);
    expect(await mine.resolve("secret:db:openai", scope)).toBe("acme/openai-value-1");
    expect(() => mine.addProvider(first)).toThrow("already has a provider");
    mine.addProvider({ scheme: "db", resolve: async () => "replaced-value-2" }, { replace: true });
    expect(await mine.resolve("secret:db:openai", scope)).toBe("replaced-value-2");
  });
});

describe("a config field that holds a secret", () => {
  const field = secretRef("apiKey");

  test.each([
    ["a reference", "secret:env:OPENAI_API_KEY", true],
    ["a plain value", KEY, false],
  ])("%s", (_name, value, accepted) => {
    expect(field.safeParse(value).success).toBe(accepted);
  });

  test("a plain value is refused naming the field, never the value, unless plaintext is allowed", () => {
    const refused = field.safeParse(KEY);
    expect(JSON.stringify(refused.error?.issues)).toContain(plaintextRefusedMessage("apiKey"));
    expect(JSON.stringify(refused.error?.issues)).not.toContain(KEY);
    expect(secretRef("apiKey", { allowPlaintext: true }).safeParse(KEY).success).toBe(true);
  });

  test("resolveSecretField resolves a reference, refuses a plain value, and takes it when allowed (registered with the redactor)", async () => {
    const store = createSecretStore({ env: { SET: KEY } });
    const options = { field: "apiKey", scope };
    expect(await resolveSecretField(store, "secret:env:SET", options)).toBe(KEY);
    expect(await resolveSecretField(store, undefined, options)).toBeUndefined();
    const error = await failure(resolveSecretField(store, "plain-value-123", options));
    expect([error.code, error.message]).toEqual([AiErrorCode.PlaintextSecretRefused, plaintextRefusedMessage("apiKey")]);
    expect(await resolveSecretField(store, "plain-value-123", { ...options, allowPlaintext: true, redactor: store.redactor })).toBe("plain-value-123");
    expect(store.redactor.scrub("plain-value-123")).toBe("[secret:plaintext:apiKey]");
  });
});

describe("scanRows", () => {
  test("finds references with their path and plain values in secret fields, nothing else", () => {
    const found = scanRows([
      { id: "files", options: { kind: "s3", accessKeyId: "secret:env:A", secretAccessKey: "plain-secret-value", secretAccessKeyEnv: "S", prefix: "p/" } },
      { id: "mcp", options: { servers: [{ token: "secret:file:/run/t" }, { name: "x" }] } },
    ]);
    expect(found.references).toEqual([
      { row: "files", field: "accessKeyId", reference: "secret:env:A" },
      { row: "mcp", field: "servers[0].token", reference: "secret:file:/run/t" },
    ]);
    expect(found.plaintext).toEqual([{ row: "files", field: "secretAccessKey" }]);
  });
});
