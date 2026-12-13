import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { HostEvent, HostOptions, IHost } from "@agent-harness/host";
import { AuthAuditKind, AuthError } from "@agent-harness/plugin-auth";
import type { AuthAuditEvent } from "@agent-harness/plugin-auth";
import { OWNER_ONLY, createVisibility } from "@agent-harness/sessions/Access";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";

// The auth seam end to end, through the host only: an admin makes a token, a call authenticates with it, and what is stored and what
// the stream says never hold the token.

const root = AiCallerSchema.parse({ id: "root" });
const bob = AiCallerSchema.parse({ id: "bob" });
const admin = { caller: root, tenant: "acme" };
const dirs: string[] = [];
const hosts: IHost[] = [];

/** `root` administers the tenant acme; everyone else is an owner of their own sessions only. */
const policy = Object.assign(Object.create(OWNER_ONLY) as typeof OWNER_ONLY, {
  visibility: (caller: { id: string }) => (caller.id === "root" ? createVisibility({ everything: true, tenant: "acme" }) : createVisibility({ ownerIds: new Set([caller.id]) })),
});

const events: AuthAuditEvent[] = [];

async function open(options: HostOptions = {}, extra: Record<string, unknown>[] = []): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-auth-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      ...extra,
    ] as never,
    access: policy,
    auth: { database: true, peppers: async () => [{ version: 1, value: "a-test-pepper-0123456789" }] },
    loops: { recovery: false, embedding: false, files: false },
    onEvent: (event: HostEvent) => {
      if (event.kind === "audit") {
        events.push(event.event);
      }
    },
    ...options,
  });
  hosts.push(host);
  return host;
}

const make = (host: IHost, actor = admin) => host.createApiToken({ actor, name: "ci", callerId: "ci", callerKind: "service", callerName: "CI", scopes: ["sessions:read", "turns:run"] });

afterEach(async () => {
  events.length = 0;
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

describe("tokens through the host", () => {
  test("an admin makes a token and a call with it is the caller, tenant and scopes", async () => {
    const host = await open();
    const { token, record } = await make(host);
    expect(await host.authenticate({ kind: "bearer", token, source: "10.0.0.1" })).toMatchObject({
      ok: true,
      caller: { id: "ci", name: "CI", kind: "service" },
      tenant: "acme",
      scopes: ["sessions:read", "turns:run"],
      tokenId: record.id,
      by: "database",
    });
  });

  test("someone who does not administer the tenant cannot make, list or revoke", async () => {
    const host = await open();
    const { record } = await make(host);
    const actor = { caller: bob, tenant: "acme" };
    for (const attempt of [make(host, actor), host.listApiTokens({ actor }), host.revokeApiToken({ actor, tokenId: record.id })]) {
      expect(await attempt.catch((error: unknown) => error)).toMatchObject({ code: AiErrorCode.TokenAdminRequired });
    }
  });

  test("a token is made in the actor's tenant, and another tenant's admin cannot touch it", async () => {
    const host = await open();
    const { record } = await make(host);
    expect(record.tenant).toBe("acme");
    const elsewhere = { caller: root, tenant: "other" };
    expect(await host.revokeApiToken({ actor: elsewhere, tokenId: record.id }).catch((error: unknown) => error)).toMatchObject({ code: AiErrorCode.TokenAdminRequired });
  });

  test("a list is metadata: the hash and the token are nowhere in it", async () => {
    const host = await open();
    const { token } = await make(host);
    const listed = await host.listApiTokens({ actor: admin });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ name: "ci", callerId: "ci", scopes: ["sessions:read", "turns:run"], revokedAt: null });
    expect("secretHash" in listed[0]!).toBe(false);
    expect(JSON.stringify(listed)).not.toContain(token.slice(`agha_${listed[0]!.id}_`.length));
  });

  test("after a revoke the token is token_revoked", async () => {
    const host = await open();
    const { token, record } = await make(host);
    await host.revokeApiToken({ actor: admin, tokenId: record.id });
    expect(await host.authenticate({ kind: "bearer", token })).toMatchObject({ ok: false, code: AiErrorCode.TokenRevoked });
  });

  test("what is stored and what the stream says never hold the token or its secret", async () => {
    const host = await open();
    const { token, record } = await make(host);
    const secret = token.slice(`agha_${record.id}_`.length);
    await host.authenticate({ kind: "bearer", token, source: "10.0.0.1" });
    await host.authenticate({ kind: "bearer", token: `agha_${record.id}_${"B".repeat(43)}`, source: "10.0.0.1" });
    await host.revokeApiToken({ actor: admin, tokenId: record.id });
    const stored = await host.withEnv(async (env) => await env.uow.apiTokens.getForAuth(record.id));
    expect(stored?.secretHash).toMatch(/^[0-9a-f]{64}$/);
    for (const dump of [JSON.stringify(stored), JSON.stringify(events), JSON.stringify(await host.doctor()), JSON.stringify(host.describe())]) {
      expect(dump).not.toContain(secret);
      expect(dump).not.toContain(token);
    }
    expect(events.map((event) => event.kind)).toEqual([AuthAuditKind.TokenCreated, AuthAuditKind.Succeeded, AuthAuditKind.Failed, AuthAuditKind.TokenRevoked]);
  });
});

describe("the seam in the host", () => {
  test("describe and doctor name the authenticators, the pepper and the tokens by status", async () => {
    const host = await open({ tenant: "acme" });
    const { record } = await make(host);
    await make(host);
    await host.revokeApiToken({ actor: admin, tokenId: record.id });
    expect(host.describe().auth).toBe("database");
    expect((await host.doctor()).auth).toEqual({ authenticators: ["database"], pepper: "set", tokens: { acme: { active: 1, expired: 0, revoked: 1 } } });
  });

  test("with no pepper the host refuses to start with a typed error naming the reference", async () => {
    const failure = await open({ auth: { database: true, env: {} } }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SecretError);
    expect(failure).toMatchObject({ code: "secret_not_found", message: expect.stringContaining("secret:env:AGENT_HARNESS_TOKEN_PEPPER") });
  });

  test("a row and the option are refused together", async () => {
    const failure = await open({}, [{ id: "auth", module: "@agent-harness/plugin-auth/Auth", options: { database: true } }]).catch((error: unknown) => error);
    expect(String(failure)).toContain("set it in one place");
  });

  test("without the seam, authenticate and the token methods are auth_not_configured", async () => {
    const host = await open({ auth: undefined as never });
    for (const attempt of [host.authenticate({ kind: "bearer", token: "agha_x" }), make(host)]) {
      expect(await attempt.catch((error: unknown) => error)).toBeInstanceOf(AuthError);
      expect(await attempt.catch((error: unknown) => error)).toMatchObject({ code: AiErrorCode.AuthNotConfigured });
    }
  });
});

describe("the doctor's warnings", () => {
  test.each([
    ["a launch variable that is empty", { launch: { tokenEnv: "AUTH_TEST_LAUNCH", tenant: "t" }, env: {} }, "launch authenticator's environment variable is empty"],
    [
      "a static row past its expires_at",
      { static: [{ id: "Ab12Cd34Ef56", hash: `hmac:v1:${"ab".repeat(32)}`, caller: { id: "ci" }, tenant: "t", scopes: ["*"], expires_at: "2030-01-01T00:00:00Z" }] },
      "static token rows are past their expires_at: Ab12Cd34Ef56",
    ],
  ])("%s", async (_name, auth, warning) => {
    const host = await open({ auth: { peppers: async () => [{ version: 1, value: "a-test-pepper-0123456789" }], ...auth } });
    expect((await host.doctor()).warnings.join("\n")).toContain(warning);
  });
});
