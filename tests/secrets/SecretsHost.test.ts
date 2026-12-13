import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { createDbSecretProvider } from "@agent-harness/plugin-secrets/Db";
import { OWNER_ONLY, createVisibility } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { parseSecretRef } from "@agent-harness/sessions/secrets/SecretStore";

// The encrypted secret store end to end, through the host only: set, list names, resolve through the provider, rotate, delete.

const ann = AiCallerSchema.parse({ id: "ann" });
const boss = AiCallerSchema.parse({ id: "boss" });
const KEY = "ab".repeat(32);
const dirs: string[] = [];
const hosts: IHost[] = [];

const policy: IAccessPolicy = Object.assign(Object.create(OWNER_ONLY) as IAccessPolicy, {
  visibility: (caller: { id: string }) => (caller.id === "boss" ? createVisibility({ everything: true }) : OWNER_ONLY.visibility(caller as never)),
});

async function open(masterKey: string | undefined): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-secrets-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
    ] as never,
    tenant: "acme",
    access: policy,
    secretMasterKey: async () => masterKey,
    loops: { files: false, recovery: false },
  });
  hosts.push(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

test("set, list names, resolve through the provider, rotate, delete: no method returns a value", async () => {
  const host = await open(KEY);
  const provider = createDbSecretProvider({
    withUnit: async (work) => await host.withEnv(async (env) => await work(env.uow)),
    masterKey: async () => KEY,
    clock: (await host.env()).clock,
  });
  const resolve = async (path: string) => await provider.resolve(parseSecretRef(`secret:db:${path}`)!, { tenant: "acme", callerId: "ann" });
  const value = "sk-end-to-end-9f8e7d";

  const returned: unknown[] = [
    await host.setSecret({ actor: ann, scope: "user", name: "openai", value }),
    await host.setSecret({ actor: boss, scope: "tenant", name: "shared", value: `${value}-tenant` }),
  ];
  returned.push(await host.listSecrets({ actor: ann, scope: "user" }), await host.listSecrets({ actor: boss, scope: "tenant" }));
  expect((returned[2] as { name: string }[]).map((one) => one.name)).toEqual(["openai"]);
  expect((returned[3] as { name: string }[]).map((one) => one.name)).toEqual(["shared"]);

  expect(await resolve("openai")).toBe(value);
  expect(await resolve("shared")).toBe(`${value}-tenant`);

  returned.push(await host.rotateSecretKeys({ actor: boss, dataKey: true }));
  expect(returned.at(-1)).toEqual({ data: { keyVersion: 2, reencrypted: 2 } });
  expect(await resolve("openai")).toBe(value);

  await host.deleteSecret({ actor: ann, scope: "user", name: "openai" });
  expect(await resolve("openai")).toBeNull();
  expect(JSON.stringify(returned)).not.toContain(value);
  expect(JSON.stringify(returned)).not.toContain(KEY);
});

test("without a master key the host refuses to store, and stores nothing", async () => {
  const host = await open(undefined);
  await expect(host.setSecret({ actor: ann, scope: "user", name: "openai", value: "sk-123456" })).rejects.toMatchObject({ code: "secret_store_unavailable" });
  expect(await host.listSecrets({ actor: ann, scope: "user" })).toEqual([]);
});
