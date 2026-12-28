import "@agent-harness/host/PluginBindings";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerKind, AiErrorCode } from "@agent-harness/core";
import { bootHarness } from "@agent-harness/kernel";
import { Auth, AuthService, newApiToken } from "@agent-harness/plugin-auth";
import type { IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";
import { STRESS_DOOR_TOKEN_ID } from "../../plugins/providers/src/StressDoor";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const AUTH = { id: "auth", module: "@agent-harness/plugin-auth/Auth", options: {} };
const DOOR = "@agent-harness/plugin-providers/StressDoor";

async function boot(options: Record<string, unknown> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "stress-door-"));
  dirs.push(dataDir);
  const kernel = await bootHarness({ plugins: [] });
  await kernel.mount(AUTH as never);
  await kernel.mount({ id: "door", module: DOOR, options: { dataDir, ...options } } as never);
  const service = kernel.root.get("auth") as AuthService;
  const file = join(dataDir, "stress", "driver.json");
  const driver = () => JSON.parse(readFileSync(file, "utf8")) as { token: string; pid: number; startedAt: string; port?: number };
  return { kernel, service, file, driver, dataDir };
}

const bearer = (token: string) => ({ kind: "bearer", token, source: null }) as never;

describe("the stress door", () => {
  test("the token in driver.json is accepted as a service caller with all scopes", async () => {
    const { kernel, service, driver } = await boot();
    try {
      const result = await service.auth.authenticate(bearer(driver().token));
      expect(result).toMatchObject({ ok: true, caller: { id: "stress-driver", kind: AiCallerKind.Service }, tenant: "default", scopes: ["*"], tokenId: null, by: "stress-door" });
      expect(driver().pid).toBe(process.pid);
      expect(service.authenticators).toContain("stress-door");
    } finally {
      await kernel.dispose();
    }
  });

  test.each([
    ["a wrong secret with the door id", () => `agha_${STRESS_DOOR_TOKEN_ID}_${"a".repeat(43)}`],
    ["another token", () => newApiToken().token],
    ["a launch token", () => "agha_launch_0123456789abcdef"],
  ])("%s is refused", async (_name, make) => {
    const { kernel, service } = await boot();
    try {
      expect(await service.auth.authenticate(bearer(make()))).toMatchObject({ ok: false, code: AiErrorCode.AuthInvalid });
    } finally {
      await kernel.dispose();
    }
  });

  test("the port is written only when given; a second start writes a new token", async () => {
    const first = await boot({ port: 4321 });
    const one = first.driver();
    await first.kernel.dispose();
    const second = await boot();
    try {
      expect(one.port).toBe(4321);
      expect(second.driver().port).toBeUndefined();
      expect(second.driver().token).not.toBe(one.token);
      expect(JSON.stringify(second.service.authenticators)).not.toContain(second.driver().token);
    } finally {
      await second.kernel.dispose();
    }
  });

  test("stopping removes the file and the authenticator", async () => {
    const { kernel, service, file } = await boot();
    await kernel.dispose();
    expect(existsSync(file)).toBe(false);
    expect(service.authenticators).not.toContain("stress-door");
  });
});

describe("the extendable auth chain", () => {
  const named = (name: string, recognised: boolean): IAuthenticator => ({
    name,
    recognises: () => recognised,
    authenticate: async () => ({ ok: true, caller: { id: name } as never, tenant: "t", scopes: [], tokenId: null, by: name }),
  });
  const clock = { now: () => new Date(0) };

  test("an added authenticator is listed last and the first recogniser decides", async () => {
    const auth = new Auth([named("first", true)], { clock });
    const remove = auth.addAuthenticator(named("second", true));
    expect(auth.authenticators()).toEqual(["first", "second"]);
    expect(await auth.authenticate(bearer("x"))).toMatchObject({ by: "first" });
    remove();
    expect(auth.authenticators()).toEqual(["first"]);
  });

  test("a prebuilt auth cannot be extended", async () => {
    const kernel = await bootHarness({ plugins: [] });
    try {
      await kernel.mount({ id: "auth", module: "@agent-harness/plugin-auth/Auth", options: { authenticate: async () => null, authenticators: () => [] } } as never);
      expect(() => (kernel.root.get("auth") as AuthService).addAuthenticator(named("x", true))).toThrow("cannot be extended");
    } finally {
      await kernel.dispose();
    }
  });
});
