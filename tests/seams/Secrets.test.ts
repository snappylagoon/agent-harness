import { afterEach, describe, expect, test } from "bun:test";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { FilesService, buildFileStore } from "@agent-harness/plugin-seams/Files";
import type { FilesPluginOptions } from "@agent-harness/plugin-seams/Files";
import { SecretStore, SecretsOptionsSchema, SecretsService, createSecretStore, liveAllowsPlaintext, liveRedactor, liveSecrets } from "@agent-harness/plugin-secrets";
import type { S3FileStore } from "@agent-harness/sessions/FileStores";

const KEY = "AKIA-example-key-1234";
const kernels: IKernel[] = [];

async function boot(...rows: { id: string; module: string; options?: Record<string, unknown> }[]): Promise<IKernel> {
  const kernel = await bootHarness({ plugins: rows });
  kernels.push(kernel);
  return kernel;
}

const secretsRow = (options?: Record<string, unknown>) => ({ id: "secrets", module: "@agent-harness/plugin-secrets", ...(options === undefined ? {} : { options }) });

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
});

describe("the secrets options", () => {
  test.each([
    ["none", {}],
    ["providers", { providers: ["env"] }],
    ["everything", { providers: ["env", "file"], env: { A: "b" }, allowPlaintext: true }],
  ])("%s are accepted", (_name, row) => {
    expect(SecretsOptionsSchema.safeParse(row).success).toBe(true);
  });

  test.each([
    ["an unknown provider", { providers: ["vault"] }],
    ["an unknown field", { extra: 1 }],
    ["a non-text env value", { env: { A: 1 } }],
  ])("%s is refused", (_name, row) => {
    expect(SecretsOptionsSchema.safeParse(row).success).toBe(false);
  });
});

describe("the secrets seam", () => {
  test("no row: no store; a row mounts it, a remount follows, removing it returns to none", async () => {
    expect([liveSecrets((await boot()).root), liveRedactor((await boot()).root)]).toEqual([null, null]);
    const kernel = await boot(secretsRow({ providers: ["env"] }));
    expect(liveSecrets(kernel.root)?.schemes()).toEqual(["env"]);
    expect((kernel.root.get("secrets") as SecretsService).schemes).toEqual(["env"]);
    expect(liveRedactor(kernel.root)).not.toBeNull();
    await kernel.replace("secrets", { options: { providers: ["env", "file"], allowPlaintext: true } });
    expect(liveSecrets(kernel.root)?.schemes()).toEqual(["env", "file"]);
    expect(liveAllowsPlaintext(kernel.root)).toBe(true);
    await kernel.unmount("secrets");
    expect(liveSecrets(kernel.root)).toBeNull();
  });

  test("a store the program built is taken as it is (wrapped, as the host passes it), with the redactor it carries", async () => {
    const store = createSecretStore({ env: {} });
    const wrapped = await boot({ ...secretsRow(), options: { store, allowPlaintext: true } });
    expect([liveSecrets(wrapped.root), liveRedactor(wrapped.root), liveAllowsPlaintext(wrapped.root)]).toEqual([store, store.redactor, true]);
    const plain = await boot({ ...secretsRow(), options: { store: { schemes: () => ["x"], resolve: async () => "v", tryResolve: async () => "v" } } });
    expect([liveSecrets(plain.root)?.schemes(), liveRedactor(plain.root)]).toEqual([["x"], null]);
  });

  test("a provider another plugin adds to the store shows in the seam's schemes", async () => {
    const store = new SecretStore();
    const kernel = await boot({ ...secretsRow(), options: { store } });
    store.addProvider({ scheme: "db", resolve: async () => null });
    expect((kernel.root.get("secrets") as SecretsService).schemes).toEqual(["db"]);
  });
});

describe("S3 credentials by reference", () => {
  const s3 = (extra: Record<string, unknown>): FilesPluginOptions => ({ kind: "s3", bucket: "b", ...extra });
  const credentials = async (kernel: IKernel) => await ((kernel.root.get("files") as FilesService).store as S3FileStore).options.credentials?.();
  const filesRow = (options: FilesPluginOptions) => ({ id: "files", module: "@agent-harness/plugin-seams/Files", options: options as Record<string, unknown> });

  test.each([
    ["references in the fields", { accessKeyId: "secret:env:KID", secretAccessKey: "secret:env:SEC" }],
    ["the *Env names, as aliases", { accessKeyIdEnv: "KID", secretAccessKeyEnv: "SEC" }],
    ["a value wins over an *Env name", { accessKeyId: "secret:env:KID", accessKeyIdEnv: "SEC", secretAccessKeyEnv: "SEC" }],
  ])("%s resolve through the secrets seam when the store is first used", async (_name, fields) => {
    const kernel = await boot(secretsRow({ env: { KID: KEY, SEC: "wJalr-example-secret-5678" } }), filesRow(s3(fields)));
    expect(await credentials(kernel)).toEqual({ accessKeyId: KEY, secretAccessKey: "wJalr-example-secret-5678" });
    // what was resolved is scrubbed from then on
    expect(liveRedactor(kernel.root)?.scrub(`id ${KEY}`)).toBe("id [secret:env:KID]");
  });

  test("a plain value still works (v1) and is scrubbed once used; a reference that names nothing is left out", async () => {
    const kernel = await boot(secretsRow({ env: {} }), filesRow(s3({ accessKeyId: KEY, secretAccessKey: "secret:env:NOPE" })));
    expect(await credentials(kernel)).toEqual({ accessKeyId: KEY });
    expect(liveRedactor(kernel.root)?.scrub(KEY)).toBe("[secret:plaintext:accessKeyId]");
  });

  test("with no secrets seam a secret:env: reference resolves from the environment", async () => {
    process.env["TEST_S3_KID_1234"] = KEY;
    try {
      const kernel = await boot(filesRow(s3({ accessKeyId: "secret:env:TEST_S3_KID_1234" })));
      expect(await credentials(kernel)).toEqual({ accessKeyId: KEY });
    } finally {
      delete process.env["TEST_S3_KID_1234"];
    }
  });

  test.each([
    ["an empty *Env variable", { accessKeyIdEnv: "KID" }, ["KID"]],
    ["an empty secret:env: reference", { accessKeyId: "secret:env:KID", secretAccessKey: "secret:env:SEC" }, ["KID", "SEC"]],
    ["a file reference is not checked here", { accessKeyId: "secret:file:/run/x" }, []],
  ])("%s is named as missing", (_name, fields, missing) => {
    expect(buildFileStore(s3(fields), { KID: "", SEC: undefined }).missingEnv).toEqual(missing);
  });
});
