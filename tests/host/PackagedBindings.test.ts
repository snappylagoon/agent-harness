import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { configureHostReleases } from "@agent-harness/host/PluginBindings";
import { councilBindings } from "@agent-harness/host/WaveNineBindings";
import { GrantStatus, PluginCapability, PluginTrust, RowSource, bootHarness } from "@agent-harness/kernel";
import type { PluginCapabilityName } from "@agent-harness/kernel";
import { runRelease } from "../../scripts/PluginRelease";

const REPO = resolve(import.meta.dir, "../..");
const COUNCIL = join(REPO, "plugins/council");
const ROSTER = JSON.stringify({
  members: [{ kind: "agent", agentId: "a", harness: "agent-harness" }],
  chair: { kind: "agent", agentId: "chair", harness: "agent-harness" },
});
const COMMAND_CONTEXT = {
  sessionId: "packaged-session",
  caller: { id: "packaged-user" },
  host: { councilPort: { prepare: async () => ({ sessionType: "council" }) } },
} as never;
const BINDING_MISSING = "council: configureCouncilUiBindings or configureCouncilBindings must be called before using UI helpers";
const ROSTER_SAVED = { ok: true, message: "Council roster saved", effects: [] };
const temps: string[] = [];

afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function link(target: string, destination: string): void {
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

async function releaseCouncil(): Promise<string> {
  const out = temp("council-packaged-release-");
  await runRelease({ folder: COUNCIL, out, dryRun: false, timeoutSeconds: 30 }, () => {});
  link(join(REPO, "node_modules"), join(out, "node_modules"));
  return join(out, "council");
}

function plugins(councilModule: string, source?: typeof RowSource.Marketplace) {
  return [
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
    { id: "data", module: "@agent-harness/plugin-data/Data", options: { gcIntervalSeconds: 0 } },
    { id: "council", module: councilModule, ...(source === undefined ? {} : { source }) },
  ];
}

function effectiveOf(kernel: Awaited<ReturnType<typeof bootHarness>>): readonly PluginCapabilityName[] {
  const guard = kernel.lookupGuard("council");
  return typeof guard.effective === "function" ? guard.effective() : guard.effective;
}

describe("packaged bindings", () => {
  test("official host-supplied release binds the actual loaded module, runs a command, reloads and disposes", async () => {
    const release = await releaseCouncil();
    const host = await configureHostReleases([release]);
    expect(host.hostReleases).toEqual([release]);
    const loaded = await import(pathToFileURL(join(release, "HostBindings.js")).href) as {
      getCouncilBindings(): Readonly<Record<string, unknown>>;
    };
    expect(loaded.getCouncilBindings().BuiltinTool).toBe(councilBindings.BuiltinTool);

    const kernel = await bootHarness({
      plugins: plugins(join(release, "Council.js")),
      ...host,
      reload: { cacheDir: temp("council-packaged-cache-") },
    });
    try {
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "council")).toMatchObject({
        status: "active",
        trust: PluginTrust.Bundled,
      });
      expect(effectiveOf(kernel)).toEqual(expect.arrayContaining([PluginCapability.InvokeModels, PluginCapability.SpawnSubagents]));
      expect(await kernel.root.commands.require("council:configure").handler!({ roster: ROSTER }, COMMAND_CONTEXT)).toEqual(ROSTER_SAVED);

      const marker = `__packaged_bindings_reload_${Date.now()}`;
      appendFileSync(join(release, "Council.js"), `\nReflect.set(globalThis, ${JSON.stringify(marker)}, true);\n`);
      expect((await kernel.reload("council")).status).toBe("applied");
      expect(Reflect.get(globalThis, marker)).toBe(true);
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "council")?.status).toBe("active");
      expect(await kernel.root.commands.require("council:configure").handler!({ roster: ROSTER }, COMMAND_CONTEXT)).toEqual(ROSTER_SAVED);
      expect(kernel.root.get("councilConversation")).toBeDefined();
      Reflect.deleteProperty(globalThis, marker);
    } finally {
      await kernel.dispose();
    }
    expect(kernel.snapshot().plugins).toEqual([]);
    expect(kernel.root.get("councilConversation")).toBeUndefined();
  }, 60_000);

  test.each([
    ["user path impostor", undefined],
    ["marketplace impostor", RowSource.Marketplace],
  ] as const)("a %s is never trusted or bound by id, path suffix or manifest", async (_label, source) => {
    const official = await releaseCouncil();
    const host = await configureHostReleases([official]);
    const out = temp("council-impostor-");
    link(join(REPO, "node_modules"), join(out, "node_modules"));
    const impostor = join(out, "council");
    cpSync(official, impostor, { recursive: true });

    const kernel = await bootHarness({
      plugins: plugins(join(impostor, "Council.js"), source),
      ...host,
      grants: {
        get: (_owner, bundleHash, capability) => ({
          status: GrantStatus.Granted,
          bundleHash,
          grantedBy: "test",
          grantedAt: 1,
          expiresAt: null,
          requestId: capability,
        }),
      },
      reload: { cacheDir: temp("council-impostor-cache-") },
    });
    try {
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "council")).toMatchObject({
        status: "active",
        trust: source === undefined ? PluginTrust.User : PluginTrust.Marketplace,
      });
      const effective = effectiveOf(kernel);
      expect(effective).not.toContain(PluginCapability.InvokeModels);
      expect(effective).not.toContain(PluginCapability.SpawnSubagents);
      expect(await kernel.root.commands.require("council:configure").handler!({ roster: ROSTER }, COMMAND_CONTEXT)).toEqual({
        ok: false,
        message: BINDING_MISSING,
      });
    } finally {
      await kernel.dispose();
    }
  }, 60_000);
});
