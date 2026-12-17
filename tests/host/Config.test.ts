import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DelegationReviewMode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { OwnerOnly, createVisibility } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";

// The models, usage, configuration, files and meta methods of docs/specs/PROTOCOL_CATALOGUE.md section 5 (G5, G6, G0, G4), through the host.

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const root = AiCallerSchema.parse({ id: "root" });
const dirs: string[] = [];
const hosts: IHost[] = [];

const CATALOGUE = {
  labs: {
    labs: [
      {
        id: "x",
        name: "X",
        models: [
          {
            id: "m",
            name: "M",
            context_length: 32000,
            architecture: { input_modalities: ["text"], output_modalities: ["text"] },
            top_provider: { max_completion_tokens: 16000 },
            supported_parameters: ["max_tokens"],
          },
        ],
      },
    ],
  },
  providers: {
    providers: [
      {
        id: "fake",
        protocol: "fake",
        connection: { region: "eu-west-1" },
        models: [{ id: "other-model", lab_model: "x/m", key: "other" }],
      },
    ],
  },
};

/** `root` is an operator and a tenant administrator; everyone else is owner-only. */
const policy: IAccessPolicy = (() => {
  const owner = new OwnerOnly();
  return {
    canView: (c, s) => owner.canView(c, s),
    canRun: (c, s) => owner.canRun(c, s),
    canAdmin: (c, s) => owner.canAdmin(c, s),
    canSearchMemory: () => true,
    canSearchHistory: () => true,
    canReadFull: () => true,
    canConfigureTypes: (c) => c.id === "root",
    visibility: (c) => (c.id === "root" ? createVisibility({ everything: true }) : owner.visibility(c)),
  };
})();

async function open(options: { readonly tenant?: string; readonly catalogue?: boolean } = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-config-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      ...(options.catalogue === true
        ? [
            { id: "models", module: "@agent-harness/plugin-models/Inline", options: CATALOGUE },
          ]
        : []),
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    access: policy,
    files: new MemoryFileStore(),
    loops: { files: false, recovery: false },
    ...(options.tenant === undefined ? {} : { tenant: options.tenant }),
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

const refusedWith = async (work: Promise<unknown>): Promise<{ code?: string; detail?: unknown }> =>
  await work.then(
    () => ({}),
    (error: { code?: string; detail?: unknown }) => error,
  );

describe("models", () => {
  test("a listing holds the offering with its price slot, without the provider's connection", async () => {
    const host = await open({ catalogue: true });
    const offering = (await host.models({ providerId: "fake" })).find((row) => row.address === "fake:other-model");
    expect(offering).toMatchObject({ key: "other", providerId: "fake", modelId: "other-model", enabled: true, deprecated: false, pricing: null });
    expect(JSON.stringify(offering)).not.toContain("eu-west-1");
    expect(await host.models({ providerId: "nowhere" })).toEqual([]);
  });

  const lookups: readonly (readonly [string, string, string])[] = [
    ["by address", "fake:other-model", ""],
    ["by key", "other", ""],
    ["no colon, no such card", "nocolon", "no_route"],
    ["unknown provider", "ghost:m", "unknown_provider"],
    ["unknown model", "fake:ghost", "unknown_model"],
  ];
  test.each(lookups)("model %s", async (_label, address, code) => {
    const host = await open({ catalogue: true });
    if (code === "") {
      expect((await host.model({ address })).address).toBe("fake:other-model");
    } else {
      expect((await refusedWith(host.model({ address }))).code).toBe(code);
    }
  });
});

describe("usage", () => {
  test("a report and the active counts cover the viewable sessions only; a session's usage needs view", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    await host.generate({ caller: ann, sessionId: session.id, message: "hi" });
    expect((await host.usageReport({ caller: ann })).rows[0]).toMatchObject({ sessions: 1, turns: 1 });
    expect((await host.usageReport({ caller: bob })).rows[0]).toMatchObject({ sessions: 0, turns: 0 });
    expect((await host.usageReport({ caller: root })).rows[0]).toMatchObject({ sessions: 1 });
    expect((await host.countActiveTurns({ caller: ann })).total).toBe(0);
    expect((await host.sessionUsage({ caller: ann, sessionId: session.id })).turns).toBe(1);
    expect((await refusedWith(host.sessionUsage({ caller: bob, sessionId: session.id }))).code).toBe("session_not_found");
  });
});

describe("configuration", () => {
  test("settingKeys lists the settings and the host keys", async () => {
    const host = await open();
    const { keys, hostKeys } = host.settingKeys();
    expect(keys).toContain("files.maxBytes");
    expect(hostKeys).toContain("tenant");
  });

  test("explain of an unknown key is the coded unknown_setting with the closest keys", async () => {
    const host = await open();
    const refused = await refusedWith(host.explain("files.maxByte"));
    expect(refused.code).toBe("unknown_setting");
    expect((refused.detail as { matches: string[] }).matches).toContain("files.maxBytes");
  });

  test("explain names delegation.review with its code default, off", async () => {
    const host = await open();
    const explained = await host.explain("delegation.review");
    expect([explained.key, explained.value]).toEqual(["delegation.review", DelegationReviewMode.Off]);
  });

  test("types and their settings are read by anyone; only an operator writes a version", async () => {
    const host = await open();
    expect((await host.listSessionTypes({ caller: ann })).items.map((row) => row.code)).toContain("chat");
    expect((await host.getSessionType({ caller: ann, code: "chat" })).sessionType.code).toBe("chat");
    expect((await refusedWith(host.getSessionType({ caller: ann, code: "ghost" }))).code).toBe("session_type_not_found");
    const update = { code: "chat", config: { files: { maxPerSession: 5 } } };
    expect((await refusedWith(host.updateSessionTypeSettings({ caller: ann, ...update }))).code).toBe("type_settings_forbidden");
    const written = await host.updateSessionTypeSettings({ caller: root, ...update });
    expect(written.changed).toBe(true);
    expect((await host.getSessionTypeSettings({ caller: ann, code: "chat" })).settings?.version).toBe(written.settings.version);
    expect((await host.listSessionTypeSettingsVersions({ caller: ann, code: "chat" })).items[0]?.version).toBe(written.settings.version);
    expect((await refusedWith(host.getSessionTypeSettings({ caller: ann, code: "chat", version: 99 }))).code).toBe("settings_version_not_found");
  });

  test("isOperator and isTenantAdmin follow the access policy", async () => {
    const host = await open();
    expect([host.isOperator(root), host.isOperator(ann)]).toEqual([true, false]);
    expect([host.isTenantAdmin(root), host.isTenantAdmin(ann)]).toEqual([true, false]);
  });
});

describe("files and meta", () => {
  test("getFile shows the ingest state; readFile gives the window, and refuses a range it cannot serve", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    const file = await host.attach({ caller: ann, sessionId: session.id, name: "a.txt", mediaType: "text/plain", data: new TextEncoder().encode("0123456789") });
    expect((await host.getFile({ caller: ann, fileId: file.id })).ingestState).toBe(file.ingestState);
    expect((await refusedWith(host.getFile({ caller: bob, fileId: file.id }))).code).toBe("file_not_found");
    const read = await host.readFile({ caller: ann, fileId: file.id, range: { start: 3, end: 100 } });
    expect([read.range, read.length, await new Response(read.stream).text()]).toEqual([{ start: 3, end: 10 }, 7, "3456789"]);
    for (const range of [{ start: 6, end: 3 }, { start: -1 }, { start: 10 }, { start: 1.5 }]) {
      expect((await refusedWith(host.readFile({ caller: ann, fileId: file.id, range }))).code).toBe("range_not_satisfiable");
    }
  });

  test("whoami gives the caller, the tenant and the features", async () => {
    const host = await open({ tenant: "acme" });
    expect(host.whoami(ann)).toEqual({ caller: ann, tenant: "acme", features: { embedding: "none", files: "memory", extractors: "none" } });
  });
});
