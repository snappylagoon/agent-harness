import { afterEach, describe, expect, test } from "bun:test";

import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { PluginKind, PluginTrust, bootHarness, pluginKind } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { hashStaticToken, newApiToken } from "@agent-harness/plugin-auth";
import * as authModule from "@agent-harness/plugin-auth/Auth";
import authSeam, { AuthService, liveAuth } from "@agent-harness/plugin-auth/Auth";
import * as secretsModule from "@agent-harness/plugin-secrets";
import secretsSeam, { SecretsService } from "@agent-harness/plugin-secrets";
import * as storageModule from "@agent-harness/plugin-storage/Storage";
import storageSeam, { StorageService } from "@agent-harness/plugin-storage/Storage";

// Wave Three separates the auth, secrets and storage seams behind named public
// entries. These checks exercise the actual bundled module objects through the
// engine kernel, so the same assertions hold after the in-tree packages are
// replaced with the external tarball builds.

const AUTH = "@agent-harness/plugin-auth/Auth";
const SECRETS = "@agent-harness/plugin-secrets";
const STORAGE = "@agent-harness/plugin-storage/Storage";

const PEPPER = "wave-three-pepper-0123456789";
const SECRET_NAME = "WAVE_THREE_SECRET";
const SECRET_VALUE = "wave-three-secret-value-0123456789";

type BundledPlugin = {
  readonly default?: {
    readonly name?: string;
    readonly capabilities?: readonly string[];
  };
};

const booted: IKernel[] = [];

function track(kernel: IKernel): IKernel {
  booted.push(kernel);
  return kernel;
}

function pluginOf(kernel: IKernel, id: string) {
  const plugin = kernel.snapshot().plugins.find((candidate) => candidate.id === id);
  if (plugin === undefined) {
    throw new Error(`the ${id} plugin did not mount`);
  }
  return plugin;
}

async function boot(plugins: readonly { readonly id: string; readonly module: string; readonly options?: Record<string, unknown> }[]): Promise<IKernel> {
  return track(await bootHarness({ plugins: plugins as never, modules: BUNDLED_MODULES }));
}

afterEach(async () => {
  await Promise.all(booted.splice(0).map((kernel) => kernel.dispose()));
});

describe("the bundled Wave One module entries", () => {
  test.each([
    [AUTH, "auth", authSeam, authModule],
    [SECRETS, "secrets", secretsSeam, secretsModule],
    [STORAGE, "storage", storageSeam, storageModule],
  ] as const)("%s exposes the same named module object the engine bundles", (module, name, seam, publicModule) => {
    expect((BUNDLED_MODULES[module] as BundledPlugin).default).toBe(seam);
    expect(BUNDLED_MODULES[module]).toBe(publicModule);
    expect((BUNDLED_MODULES[module] as BundledPlugin).default?.name).toBe(name);
    expect((BUNDLED_MODULES[module] as BundledPlugin).default?.capabilities).toEqual([]);
  });

  test("the storage entry exports its service and bundled module identity", () => {
    expect((storageModule as { StorageService?: unknown }).StorageService).toBe(StorageService);
    expect((BUNDLED_MODULES[STORAGE] as { StorageService?: unknown }).StorageService).toBe(StorageService);
    expect((BUNDLED_MODULES[STORAGE] as BundledPlugin).default).toBe(storageSeam);
  });
});

describe("the bundled auth seam", () => {
  test("mounts as bundled core and authenticates a static token while refusing a wrong one", async () => {
    const made = newApiToken();
    const row = { id: made.id, hash: hashStaticToken(made.token, PEPPER), caller: { id: "ann" }, tenant: "default", scopes: ["read"] };
    const kernel = await boot([{ id: "auth", module: AUTH, options: { static: [row], peppers: async () => [{ version: 1, value: PEPPER }] } }]);
    const plugin = pluginOf(kernel, "auth");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    expect(plugin.provides).toContain("auth");
    expect(kernel.root.get("auth")).toBeInstanceOf(AuthService);
    const service = kernel.root.get("auth") as AuthService;
    expect(service.authenticators).toEqual(["static"]);
    expect(await service.facts()).toMatchObject({ pepper: "set", database: false });

    const granted = await liveAuth(kernel.root)!.authenticate({ kind: "bearer", token: made.token });
    expect(granted).toMatchObject({ ok: true, caller: { id: "ann" }, tenant: "default", scopes: ["read"], by: "static" });

    const wrong = `${made.token.slice(0, -1)}${made.token.endsWith("A") ? "B" : "A"}`;
    const refused = await liveAuth(kernel.root)!.authenticate({ kind: "bearer", token: wrong });
    expect(refused).toMatchObject({ ok: false, code: "auth_invalid", message: "the token is not valid" });
  });
});

describe("the bundled secrets seam", () => {
  test("mounts as bundled core and resolves an env provider with redaction", async () => {
    const kernel = await boot([{ id: "secrets", module: SECRETS, options: { env: { [SECRET_NAME]: SECRET_VALUE } } }]);
    const plugin = pluginOf(kernel, "secrets");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    expect(plugin.provides).toContain("secrets");
    expect(kernel.root.get("secrets")).toBeInstanceOf(SecretsService);
    const service = kernel.root.get("secrets") as SecretsService;
    expect(service.schemes).toEqual(["env", "file"]);

    const value = await service.store.resolve("secret:env:" + SECRET_NAME, { tenant: "default", callerId: null });
    expect(value).toBe(SECRET_VALUE);
    expect(service.redactor?.scrub(`the value is ${SECRET_VALUE}`)).toBe(`the value is [secret:env:${SECRET_NAME}]`);
    expect(service.redactor?.scrub(SECRET_VALUE)).toBe(`[secret:env:${SECRET_NAME}]`);
  });
});

describe("the bundled storage seam", () => {
  test("opens and disposes the real in-memory libSQL driver", async () => {
    const kernel = await boot([{ id: "storage", module: STORAGE, options: { url: "libsql::memory:" } }]);
    const plugin = pluginOf(kernel, "storage");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    expect(plugin.provides).toContain("storage");
    const service = kernel.root.get("storage") as StorageService;
    expect(service).toBeInstanceOf(StorageService);
    expect(service.kind).toBe("mikro-libsql");
    const unit = await service.unitOfWork();
    expect(typeof unit.commit).toBe("function");
    await unit.rollback();

    await kernel.dispose();
    booted.splice(booted.indexOf(kernel), 1);
    expect(kernel.root.get("storage")).toBeUndefined();
  });
});
