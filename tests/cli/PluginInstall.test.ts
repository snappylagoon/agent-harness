import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GrantStatus, PluginTrust, bootHarness, loadPluginManifest, loadPluginsConfig } from "@agent-harness/kernel";

import { cli } from "./Support";

let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agha-cli-plugin-install-"));
});

afterEach(() => {
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
  }
});

function editJson(path: string, change: (value: Record<string, unknown>) => void): void {
  const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  change(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function fixtureSource(id: string): string {
  return [
    "export default {",
    `  name: ${JSON.stringify(id)},`,
    '  inject: ["commands"],',
    '  capabilities: ["contribute_commands"],',
    "  apply(ctx) {",
    "    ctx.commands.register(",
    `      ${JSON.stringify(`${id}:ping`)},`,
    "      {",
    '        kind: "action",',
    '        description: "A fixture command from the installed package",',
    '        access: "read",',
    "        handler: (values, context) => ({ ok: true, message: `pong ${String(values.name ?? \"\")} from ${context.sessionId}`, effects: [] }),",
    "      },",
    "      ctx,",
    "    );",
    "  },",
    "};",
    "",
  ].join("\n");
}

async function builtFixture(name = "fixture"): Promise<{ readonly target: string; readonly releaseDir: string }> {
  const target = join(work, name);
  expect((await cli(["plugin", "create", target])).code).toBe(0);
  editJson(join(target, "plugin.json"), (manifest) => void (manifest["capabilities"] = ["contribute_commands"]));
  writeFileSync(join(target, "src", "index.ts"), fixtureSource(name));
  const built = await cli(["plugin", "build", target, "--json"]);
  expect(built.code, built.err || built.out).toBe(0);
  return { target, releaseDir: join(target, "dist", "plugins", name) };
}

function linkDir(target: string, destination: string): void {
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

describe("plugin install and uninstall end to end", () => {
  test("builds a package, installs it offline, activates it through a user plugins file, runs its command and removes it", async () => {
    const { releaseDir } = await builtFixture();
    const dest = join(work, "installed");
    const configPath = join(work, "user-config", "config.json");
    const env = { AGENT_HARNESS_CONFIG: configPath };

    const installed = await cli(["plugin", "install", releaseDir, "--dest", dest, "--json"], { env });
    expect(installed.code, installed.err || installed.out).toBe(0);
    expect(installed.err).toBe("");
    expect(installed.fake.calls).toEqual([]);
    const folder = join(dest, "fixture");
    const modulePath = join(folder, "index.js");
    const answer = installed.json() as {
      ok: boolean;
      package: string;
      dest: string;
      folder: string;
      id: string;
      version: string;
      entry: string;
      module: string;
      files: { name: string; bytes: number; sha256: string }[];
    };
    expect(answer).toMatchObject({ ok: true, package: releaseDir, dest, folder, id: "fixture", version: "0.1.0", entry: "index.js", module: modulePath });
    expect(answer.files.map((file) => file.name).sort()).toEqual(["index.js", "plugin.json"]);
    for (const file of answer.files) {
      expect(file.bytes).toBeGreaterThan(0);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(readdirSync(folder).sort()).toEqual([".agh-install.json", "index.js", "plugin.json"]);
    expect(existsSync(configPath)).toBe(false);

    const marker = JSON.parse(readFileSync(join(folder, ".agh-install.json"), "utf8")) as Record<string, unknown>;
    expect(marker).toMatchObject({ schema: 1, id: "fixture", version: "0.1.0", entry: "index.js" });
    expect(Object.keys(marker).sort()).toEqual(["entry", "files", "id", "schema", "version"]);
    const loaded = loadPluginManifest(folder);
    expect(loaded.ok && loaded.manifest.id).toBe("fixture");
    expect(JSON.parse(readFileSync(join(folder, "plugin.json"), "utf8"))).not.toHaveProperty("trust");
    expect(JSON.parse(readFileSync(join(folder, "plugin.json"), "utf8"))).not.toHaveProperty("kind");

    const pluginsFile = join(work, "plugins.yaml");
    writeFileSync(pluginsFile, `plugins:\n  - id: "fixture"\n    module: ${JSON.stringify(modulePath)}\n`);
    const rows = loadPluginsConfig(pluginsFile).plugins;

    const denied = await bootHarness({ plugins: rows });
    try {
      expect(denied.snapshot().plugins.find((plugin) => plugin.id === "fixture")).toMatchObject({
        id: "fixture",
        trust: PluginTrust.User,
        status: "failed",
      });
      expect(denied.root.commands.ids()).not.toContain("fixture:ping");
    } finally {
      await denied.dispose();
    }
    expect(denied.snapshot().plugins).toEqual([]);

    const kernel = await bootHarness({
      plugins: rows,
      grants: {
        get: (owner, bundleHash, capability) =>
          owner === "fixture" && capability === "contribute_commands"
            ? { status: GrantStatus.Granted, bundleHash, grantedBy: "test", grantedAt: 1, expiresAt: null, requestId: capability }
            : null,
      },
    });
    try {
      const row = kernel.snapshot().plugins.find((plugin) => plugin.id === "fixture");
      expect(row).toMatchObject({ status: "active", trust: PluginTrust.User });
      expect(row?.trust).not.toBe(PluginTrust.Bundled);
      expect(kernel.snapshot().registries.commands).toContainEqual({ id: "fixture:ping", owner: "fixture" });
      const handler = kernel.root.commands.require("fixture:ping").handler!;
      expect(await handler({ name: "world" }, { sessionId: "s1", caller: { id: "user" }, host: {} } as never)).toEqual({
        ok: true,
        message: "pong world from s1",
        effects: [],
      });
      await kernel.unmount("fixture");
      expect(kernel.root.commands.ids()).not.toContain("fixture:ping");
    } finally {
      await kernel.dispose();
    }
    expect(kernel.snapshot().plugins).toEqual([]);

    const removed = await cli(["plugin", "uninstall", "fixture", "--dest", dest, "--json"], { env });
    expect(removed.code, removed.err || removed.out).toBe(0);
    expect(removed.fake.calls).toEqual([]);
    expect(removed.json()).toEqual({ ok: true, id: "fixture", folder, removed: true });
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(configPath)).toBe(false);

    const reinstalled = await cli(["plugin", "install", releaseDir, "--dest", dest], { env });
    expect(reinstalled.code).toBe(0);
    expect(existsSync(folder)).toBe(true);
    expect((await cli(["plugin", "uninstall", "fixture", "--dest", dest])).code).toBe(0);
    expect(existsSync(folder)).toBe(false);
  }, 60_000);
});

describe("plugin install validation and safety", () => {
  test("refuses a source project instead of a built release", async () => {
    const target = join(work, "source");
    expect((await cli(["plugin", "create", target])).code).toBe(0);
    const dest = join(work, "dest");
    const run = await cli(["plugin", "install", target, "--dest", dest, "--json"]);
    expect(run.code).toBe(1);
    const answer = run.json() as { ok: boolean; problems: { rule: string }[] };
    expect(answer.ok).toBe(false);
    expect(answer.problems.map((problem) => problem.rule)).toContain("not-a-built-release");
    expect(existsSync(dest)).toBe(false);
  });

  test.each([
    {
      label: "a manifest entry that escapes the package",
      mutate: (dir: string) => editJson(join(dir, "plugin.json"), (manifest) => void (manifest["entry"] = "../outside.js")),
      rule: "entry-escape",
    },
    {
      label: "a missing entry file",
      mutate: (dir: string) => editJson(join(dir, "plugin.json"), (manifest) => void (manifest["entry"] = "missing.js")),
      rule: "entry-missing",
    },
    {
      label: "a package with a symbolic link",
      mutate: (dir: string) => {
        const outside = join(work, "outside");
        mkdirSync(outside);
        linkDir(outside, join(dir, "linked"));
      },
      rule: "symlink-refused",
    },
    {
      label: "a multi-entry manifest without a single entry selection",
      mutate: (dir: string) => editJson(join(dir, "plugin.json"), (manifest) => {
        delete manifest["entry"];
        manifest["entries"] = { Main: { name: "fixture-main" } };
      }),
      rule: "multi-entry-unsupported",
    },
    {
      label: "a host that is too old for min_host_version",
      mutate: (dir: string) => editJson(join(dir, "plugin.json"), (manifest) => void (manifest["min_host_version"] = "9.0.0")),
      rule: "host-incompatible",
    },
  ])("refuses $label before writing anything", async ({ mutate, rule }) => {
    const { releaseDir } = await builtFixture();
    const tampered = join(work, "tampered");
    cpSync(releaseDir, tampered, { recursive: true });
    mutate(tampered);
    const dest = join(work, "dest");
    const run = await cli(["plugin", "install", tampered, "--dest", dest, "--json"]);
    expect(run.code).toBe(1);
    const answer = run.json() as { ok: boolean; problems: { rule: string }[] };
    expect(answer.ok).toBe(false);
    expect(answer.problems.map((problem) => problem.rule)).toContain(rule);
    expect(existsSync(dest)).toBe(false);
  });

  test("accepts a compatible explicit --host-version", async () => {
    const { releaseDir } = await builtFixture();
    const tampered = join(work, "newer");
    cpSync(releaseDir, tampered, { recursive: true });
    editJson(join(tampered, "plugin.json"), (manifest) => void (manifest["min_host_version"] = "9.0.0"));
    const dest = join(work, "dest");
    expect((await cli(["plugin", "install", tampered, "--dest", dest])).code).toBe(1);
    const accepted = await cli(["plugin", "install", tampered, "--dest", dest, "--host-version", "9.0.0"]);
    expect(accepted.code, accepted.err || accepted.out).toBe(0);
    expect(existsSync(join(dest, "fixture", "index.js"))).toBe(true);
  });

  test("refuses overwrites, destination overlaps and unsafe destination paths", async () => {
    const { releaseDir } = await builtFixture();
    expect((await cli(["plugin", "install", releaseDir])).code).toBe(2);

    const dest = join(work, "dest");
    mkdirSync(join(dest, "fixture"), { recursive: true });
    writeFileSync(join(dest, "fixture", "keep.txt"), "kept");
    const overwrite = await cli(["plugin", "install", releaseDir, "--dest", dest]);
    expect(overwrite.code).toBe(2);
    expect(overwrite.err).toContain("refusing to overwrite");
    expect(readdirSync(join(dest, "fixture"))).toEqual(["keep.txt"]);
    expect(readFileSync(join(dest, "fixture", "keep.txt"), "utf8")).toBe("kept");

    const inside = join(releaseDir, "inside");
    const overlap = await cli(["plugin", "install", releaseDir, "--dest", inside]);
    expect(overlap.code).toBe(2);
    expect(overlap.err).toContain("must be outside the package folder");
    expect(existsSync(inside)).toBe(false);

    const fileDest = join(work, "not-a-folder");
    writeFileSync(fileDest, "keep");
    const notDir = await cli(["plugin", "install", releaseDir, "--dest", fileDest]);
    expect(notDir.code).toBe(2);
    expect(notDir.err).toContain("not a folder");
    expect(readFileSync(fileDest, "utf8")).toBe("keep");
  });

  test("uninstall refuses paths, unmarked folders and tampered markers without deleting anything", async () => {
    const dest = join(work, "dest");
    const victim = join(dest, "victim");
    mkdirSync(victim, { recursive: true });
    writeFileSync(join(victim, "keep.txt"), "kept");
    const refused = await cli(["plugin", "uninstall", "victim", "--dest", dest]);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("refusing to remove");
    expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("kept");
    expect(lstatSync(victim).isDirectory()).toBe(true);

    const escape = await cli(["plugin", "uninstall", "../escape", "--dest", dest]);
    expect(escape.code).toBe(2);
    expect(escape.err).toContain("not a plugin id");

    const { releaseDir } = await builtFixture();
    expect((await cli(["plugin", "install", releaseDir, "--dest", dest])).code).toBe(0);
    const installed = join(dest, "fixture");
    editJson(join(installed, ".agh-install.json"), (marker) => void (marker["id"] = "other"));
    const tampered = await cli(["plugin", "uninstall", "fixture", "--dest", dest]);
    expect(tampered.code).toBe(2);
    expect(tampered.err).toContain("invalid install marker");
    expect(existsSync(join(installed, "index.js"))).toBe(true);

    rmSync(join(installed, ".agh-install.json"));
    const unmarked = await cli(["plugin", "uninstall", "fixture", "--dest", dest]);
    expect(unmarked.code).toBe(2);
    expect(unmarked.err).toContain(".agh-install.json");
    expect(existsSync(join(installed, "index.js"))).toBe(true);
  });
});
