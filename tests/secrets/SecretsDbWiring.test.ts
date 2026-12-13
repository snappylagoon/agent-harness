import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OWNER_ONLY, createVisibility } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";

// The `db` provider is part of the host's secret store: set a secret, resolve it through the store the session env holds.

const boss = AiCallerSchema.parse({ id: "boss" });
const KEY = "cd".repeat(32);
const dirs: string[] = [];
const hosts: IHost[] = [];

const policy: IAccessPolicy = Object.assign(Object.create(OWNER_ONLY) as IAccessPolicy, {
  visibility: (caller: { id: string }) => (caller.id === "boss" ? createVisibility({ everything: true }) : OWNER_ONLY.visibility(caller as never)),
});

async function open(options: { readonly secrets: boolean; readonly masterKey: string | undefined }): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-db-wiring-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
    ] as never,
    tenant: "acme",
    access: policy,
    ...(options.secrets ? { secrets: {} } : {}),
    secretMasterKey: async () => options.masterKey,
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

test("a tenant secret set through the host resolves through the secret store, and the store lists the db scheme", async () => {
  const host = await open({ secrets: true, masterKey: KEY });
  await host.setSecret({ actor: boss, scope: "tenant", name: "openai", value: "sk-live-0123456789abcdef" });
  const env = await host.env();
  expect(env.secrets?.schemes()).toContain("db");
  expect(await env.secrets?.resolve("secret:db:openai", { tenant: "acme", callerId: "boss" })).toBe("sk-live-0123456789abcdef");
});

test("a value resolved through the db scheme is registered with the redactor", async () => {
  const host = await open({ secrets: true, masterKey: KEY });
  await host.setSecret({ actor: boss, scope: "tenant", name: "webhook", value: "whsec-abcdefghijklmnop" });
  const env = await host.env();
  await env.secrets?.resolve("secret:db:webhook", { tenant: "acme", callerId: "boss" });
  expect(env.redactor?.scrub("the header was whsec-abcdefghijklmnop today")).toBe("the header was [secret:db:webhook] today");
});

test("another tenant's store does not find it, and a missing master key refuses and never falls back", async () => {
  const withKey = await open({ secrets: true, masterKey: KEY });
  await withKey.setSecret({ actor: boss, scope: "tenant", name: "openai", value: "sk-live-0123456789abcdef" });
  expect(await (await withKey.env()).secrets?.tryResolve("secret:db:openai", { tenant: "other", callerId: "boss" })).toBeNull();

  const without = await open({ secrets: true, masterKey: undefined });
  await expect((await without.env()).secrets?.resolve("secret:db:openai", { tenant: "acme", callerId: "boss" })).rejects.toMatchObject({
    code: "secret_store_unavailable",
  });
});

test("with no secrets seam there is no store, so nothing is added", async () => {
  const host = await open({ secrets: false, masterKey: KEY });
  expect((await host.env()).secrets).toBeNull();
});
