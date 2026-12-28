import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { PluginKind, PluginTrust, bootHarness, pluginKind } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { hashStaticToken, newApiToken } from "@agent-harness/plugin-auth";
import * as authModule from "@agent-harness/plugin-auth/Auth";
import authSeam, { AuthService, liveAuth } from "@agent-harness/plugin-auth/Auth";
import * as secretsModule from "@agent-harness/plugin-secrets";
import secretsSeam, { SecretsService } from "@agent-harness/plugin-secrets";
import * as storageModule from "@agent-harness/plugin-storage/Storage";
import storageSeam, { StorageService } from "@agent-harness/plugin-storage/Storage";
import * as agentHarnessModule from "@agent-harness/plugin-harnesses/AgentHarness";
import agentHarnessSeam from "@agent-harness/plugin-harnesses/AgentHarness";
import * as harnessRouterModule from "@agent-harness/plugin-harnesses/Router";
import harnessRouterSeam, { HarnessRouteError, HarnessRouter } from "@agent-harness/plugin-harnesses/Router";
import * as modelsInlineModule from "@agent-harness/plugin-models/Inline";
import modelsInlineSeam from "@agent-harness/plugin-models/Inline";
import * as traceArchiveModule from "@agent-harness/plugin-trace/Archive";
import traceArchiveSeam, { provenanceFile, readProvenance, TraceArchive } from "@agent-harness/plugin-trace/Archive";

// Wave Three separates the auth, secrets and storage seams behind named public
// entries. These checks exercise the actual bundled module objects through the
// engine kernel, so the same assertions hold after the in-tree packages are
// replaced with the external tarball builds.

const AUTH = "@agent-harness/plugin-auth/Auth";
const SECRETS = "@agent-harness/plugin-secrets";
const STORAGE = "@agent-harness/plugin-storage/Storage";
const MODELS = "@agent-harness/plugin-models/Inline";
const TRACE = "@agent-harness/plugin-trace/Archive";
const HARNESS_OWN = "@agent-harness/plugin-harnesses/AgentHarness";
const HARNESS_ROUTER = "@agent-harness/plugin-harnesses/Router";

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
const dirs: string[] = [];

function track(kernel: IKernel): IKernel {
  booted.push(kernel);
  return kernel;
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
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
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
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

describe("the bundled Wave Four model, trace and harness entries", () => {
  test.each([
    [MODELS, "models-inline", modelsInlineSeam, modelsInlineModule],
    [TRACE, "trace-archive", traceArchiveSeam, traceArchiveModule],
    [HARNESS_OWN, HARNESS_NAME, agentHarnessSeam, agentHarnessModule],
    [HARNESS_ROUTER, "harness-router", harnessRouterSeam, harnessRouterModule],
  ] as const)("%s exposes the same named module object the engine bundles", (module, name, seam, publicModule) => {
    expect((BUNDLED_MODULES[module] as BundledPlugin).default).toBe(seam);
    expect(BUNDLED_MODULES[module]).toBe(publicModule);
    expect((BUNDLED_MODULES[module] as BundledPlugin).default?.name).toBe(name);
    expect((BUNDLED_MODULES[module] as BundledPlugin).default?.capabilities).toEqual([]);
  });

  test("the trace and harness entries export their services and bundled module identity", () => {
    expect((traceArchiveModule as { TraceArchive?: unknown }).TraceArchive).toBe(TraceArchive);
    expect((BUNDLED_MODULES[TRACE] as { TraceArchive?: unknown }).TraceArchive).toBe(TraceArchive);
    expect((harnessRouterModule as { HarnessRouter?: unknown }).HarnessRouter).toBe(HarnessRouter);
    expect((BUNDLED_MODULES[HARNESS_ROUTER] as { HarnessRouter?: unknown }).HarnessRouter).toBe(HarnessRouter);
  });
});

describe("the bundled model inline plugin", () => {
  test("registers its inline catalogue without provider plugins or network", async () => {
    const kernel = await boot([
      {
        id: "models",
        module: MODELS,
        options: {
          labs: {
            labs: [
              {
                id: "acme",
                name: "Acme",
                models: [
                  {
                    id: "wiz",
                    name: "Wiz",
                    context_length: 8192,
                    architecture: { input_modalities: ["text"], output_modalities: ["text"], tokenizer: "Other" },
                    top_provider: { max_completion_tokens: 1024 },
                    supported_parameters: ["max_tokens"],
                  },
                ],
              },
            ],
          },
          providers: {
            providers: [
              {
                id: "acme-direct",
                protocol: "openai",
                connection: { base_url: "http://127.0.0.1:1" },
                models: [{ id: "wiz-1", lab_model: "acme/wiz", key: "wiz1" }],
              },
            ],
          },
        },
      },
    ]);
    const plugin = pluginOf(kernel, "models");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    expect(kernel.root.providers.ids()).toEqual([]);
    expect(kernel.root.models.ids()).toEqual(["acme-direct:wiz-1"]);
    expect(kernel.root.models.get("acme-direct:wiz-1")).toMatchObject({
      provider: "acme-direct",
      address: "wiz-1",
      key: "wiz1",
      lab: { id: "acme" },
      labModel: { id: "acme/wiz" },
      providerModel: { id: "wiz-1" },
      capabilities: { input: { maxTokens: 8192 }, output: { maxTokens: 1024 } },
    });
  });
});

describe("the bundled trace archive plugin", () => {
  test("appends provenance records and reads them back from disk", async () => {
    const dir = tempDir("wave-four-trace-");
    const kernel = await boot([{ id: "trace-archive", module: TRACE, options: { dir } }]);
    const plugin = pluginOf(kernel, "trace-archive");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    expect(plugin.provides).toContain("traceArchive");
    const archive = kernel.root.traceArchive;
    expect(archive).toBeInstanceOf(TraceArchive);
    expect(archive.dir).toBe(dir);

    const first = kernel.root.provenance.record({ kind: "tool", registry: "tools", id: "grep", turnId: "turn-1", ref: "session-1" });
    const second = kernel.root.provenance.record({ kind: "model", registry: "models", id: "acme-direct:wiz-1", turnId: "turn-1", ref: "session-1" });
    expect(archive.archived).toBe(2);
    expect(archive.read("turn-1")).toEqual([first, second]);
    expect(readProvenance(dir, "turn-1")).toEqual([first, second]);
    expect(provenanceFile(dir, "turn-1")).toContain(join("provenance", "turn-1.jsonl"));
  });
});

describe("the bundled harness router plugin", () => {
  test("lists the bundled own harness and refuses an unmounted one without building a CLI", async () => {
    const kernel = await boot([
      { id: "own", module: HARNESS_OWN },
      { id: "router", module: HARNESS_ROUTER },
    ]);
    const own = pluginOf(kernel, "own");
    const plugin = pluginOf(kernel, "router");
    expect(own.status).toBe("active");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    expect(plugin.provides).toContain("harnessRouter");
    const router = kernel.root.harnessRouter;
    expect(router).toBeInstanceOf(HarnessRouter);
    expect(router.ids()).toEqual([HARNESS_NAME]);
    expect(router.route(HARNESS_NAME)).toMatchObject({ id: HARNESS_NAME, capabilities: { own: true, graph: true, approvals: "hold" } });
    expect(await router.harnessFor(HARNESS_NAME)).toBeNull();
    expect(router.legacyRegistry().names()).toEqual([HARNESS_NAME]);
    expect(() => router.route("codex")).toThrow(HarnessRouteError);
    expect(kernel.root.providers.ids()).toEqual([]);
  });
});
