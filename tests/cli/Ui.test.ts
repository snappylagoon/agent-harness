import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { isIgnoredUiPluginWatchPath } from "@agent-harness/cli";
import { UI_PLUGINS_DIR_ENV } from "@agent-harness/plugin-ui/Store";

import { SERVER, cli } from "./Support";

const listed = { items: [{ id: "demo", name: "Demo", version: "1.0.0", status: "preview", lastError: null, refusals: [], entries: [{ id: "demo.pin", slot: "s", kind: "button" }], hasModule: false }] };

let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agha-cli-ui-"));
});

afterEach(() => {
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
  }
});

async function until(check: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((done) => setTimeout(done, 40));
  }
  throw new Error(`STALE: ${what}`);
}

describe("ui plugins", () => {
  test("ls prints a table of the installed plugins", async () => {
    const run = await cli(["ui", "plugins", "ls", ...SERVER], { script: { "ui.plugins.list": listed } });
    expect(run.code).toBe(0);
    expect(run.out).toContain("demo");
    expect(run.out).toContain("preview");
  });

  test.each([
    { argv: ["install", "./demo"], params: { path: resolve("./demo"), status: "preview" } },
    { argv: ["install", "./demo", "--active"], params: { path: resolve("./demo"), status: "active" } },
  ])("$argv asks the engine to install the folder as the engine reads it", async ({ argv, params }) => {
    const run = await cli(["ui", "plugins", ...argv, ...SERVER], { script: { "ui.plugins.install": { application: "applied", plugin: "demo", version: "1.0.0" } } });
    expect(run.code).toBe(0);
    expect(run.fake.calls[0]!.params).toEqual(params);
  });

  test("a refused install prints the reasons and exits 1", async () => {
    const answer = { application: "failed", problems: ["contract 9 is above this host's contract 3"], refusal: { code: "incompatible", unmet: { contract: { need: 9, have: 3 } } } };
    const run = await cli(["ui", "plugins", "install", "./demo", ...SERVER], { script: { "ui.plugins.install": answer } });
    expect(run.code).toBe(1);
    expect(run.out).toContain("contract 9 is above");
  });

  test.each([
    { verb: "enable", status: "active" },
    { verb: "disable", status: "disabled" },
  ])("$verb sets the status $status", async ({ verb, status }) => {
    const run = await cli(["ui", "plugins", verb, "demo", ...SERVER], { script: { "ui.plugins.set_status": { application: "applied" } } });
    expect(run.code).toBe(0);
    expect(run.fake.calls[0]!.params).toEqual({ id: "demo", status });
  });

  test("restore takes a version number and a bad one is a usage error", async () => {
    const ok = await cli(["ui", "plugins", "restore", "demo", "1", ...SERVER], { script: { "ui.plugins.restore": { application: "applied" } } });
    expect(ok.fake.calls[0]!.params).toEqual({ id: "demo", version: 1 });
    const bad = await cli(["ui", "plugins", "restore", "demo", "x", ...SERVER]);
    expect(bad.code).toBe(2);
  });
});

describe("ui plugins new", () => {
  test.each([
    {
      template: "manifest",
      id: "hello-manifest",
      expectedFiles: ["CHANGELOG.md", "CONTRACT.md", "sdk.d.ts", "ui.plugin.json"],
      expectedTitle: "Hello manifest",
      expectedContract: 1,
    },
    {
      template: "module",
      id: "hello_module",
      expectedFiles: ["CHANGELOG.md", "CONTRACT.md", "package.json", "sdk.d.ts", "src/index.tsx", "ui.plugin.json"],
      expectedTitle: "Hello module",
      expectedContract: 5,
    },
    {
      template: "composer",
      id: "hello-composer",
      expectedFiles: ["CHANGELOG.md", "CONTRACT.md", "package.json", "sdk.d.ts", "src/index.tsx", "ui.plugin.json"],
      expectedTitle: "Hello composer",
      expectedContract: 6,
    },
  ])("scaffolds $template offline with derived id and name, leaving no staging folder", async ({ template, id, expectedFiles, expectedTitle, expectedContract }) => {
    const target = join(work, id);
    const run = await cli(["ui", "plugins", "new", target, "--template", template, "--json"]);
    expect(run.code).toBe(0);
    expect(run.fake.calls).toEqual([]);
    const payload = run.json() as { folder: string; id: string; name: string; template: string; files: string[] };
    expect(payload).toEqual({ folder: target, id, name: expectedTitle, template, files: [...expectedFiles] });
    const manifest = JSON.parse(readFileSync(join(target, "ui.plugin.json"), "utf8")) as { id: string; name: string; contract: number };
    expect(manifest).toMatchObject({ id, name: expectedTitle, contract: expectedContract });
    expect(readdirSync(work).filter((name) => name.startsWith(".agh-ui-new-"))).toEqual([]);
  });

  test("honors explicit --id and --name, and --install / --active connects and installs", async () => {
    const target = join(work, "custom-ext");
    const run = await cli(
      ["ui", "plugins", "new", target, "--id", "custom-ext", "--name", "Custom Extension", "--template", "manifest", "--active", ...SERVER],
      { script: { "ui.plugins.install": { application: "applied", plugin: "custom-ext", version: "0.1.0" } } },
    );
    expect(run.code).toBe(0);
    expect(run.fake.calls).toHaveLength(1);
    expect(run.fake.calls[0]).toEqual({ method: "ui.plugins.install", params: { path: target, status: "active" } });
    const manifest = JSON.parse(readFileSync(join(target, "ui.plugin.json"), "utf8")) as { id: string; name: string };
    expect(manifest).toMatchObject({ id: "custom-ext", name: "Custom Extension" });
  });

  test.each([
    {
      label: "an existing folder",
      setup: (base: string) => {
        const target = join(base, "taken");
        mkdirSync(target);
        writeFileSync(join(target, "keep.txt"), "kept");
        return { target, argv: [target], env: {} as Record<string, string> };
      },
      message: "exists",
      verify: (base: string) => expect(readFileSync(join(base, "taken", "keep.txt"), "utf8")).toBe("kept"),
    },
    {
      label: "a folder inside AGENT_HARNESS_UI_PLUGINS_DIR",
      setup: (base: string) => {
        const live = join(base, "live");
        mkdirSync(live);
        return { target: join(live, "inside"), argv: [join(live, "inside")], env: { [UI_PLUGINS_DIR_ENV]: live } };
      },
      message: "live plugins folder",
      verify: (base: string) => expect(readdirSync(join(base, "live"))).toEqual([]),
    },
    {
      label: "an invalid plugin id",
      setup: (base: string) => ({ target: join(base, "Bad Id"), argv: [join(base, "Bad Id")], env: {} as Record<string, string> }),
      message: "not a plugin id",
      verify: () => undefined,
    },
    {
      label: "--id differing from the target folder basename",
      setup: (base: string) => ({ target: join(base, "folder-a"), argv: [join(base, "folder-a"), "--id", "folder-b"], env: {} as Record<string, string> }),
      message: "must equal the target folder name",
      verify: (base: string) => expect(existsSync(join(base, "folder-a"))).toBe(false),
    },
  ])("refuses $label cleanly without half-written files", async ({ setup, message, verify }) => {
    const { argv, env } = setup(work);
    const run = await cli(["ui", "plugins", "new", ...argv], { env });
    expect(run.code).toBe(2);
    expect(run.err).toContain(message);
    expect(readdirSync(work).filter((name) => name.startsWith(".agh-ui-new-"))).toEqual([]);
    verify(work);
  });
});

describe("ui plugins check, validate, apply and watch", () => {
  test("check builds src/index.tsx + CSS offline, validates manifest, and supports --json", async () => {
    const folder = join(work, "styled-mod");
    expect((await cli(["ui", "plugins", "new", folder, "--template", "module"])).code).toBe(0);
    writeFileSync(join(folder, "src", "style.css"), ".styled-mod { padding: 4px; }\n");
    const source = readFileSync(join(folder, "src", "index.tsx"), "utf8");
    writeFileSync(join(folder, "src", "index.tsx"), `import "./style.css";\n${source}`);
    const manifestPath = join(folder, "ui.plugin.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { entries: Record<string, unknown>[] };
    manifest.entries[0] = { ...manifest.entries[0]!, css: "module.css" };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const checked = await cli(["ui", "plugins", "check", folder, "--json"]);
    expect(checked.code).toBe(0);
    expect(checked.fake.calls).toEqual([]);
    expect(existsSync(join(folder, "module.js"))).toBe(true);
    expect(existsSync(join(folder, "module.css"))).toBe(true);
    expect(checked.json()).toMatchObject({
      ok: true,
      built: true,
      plugin: "styled-mod",
      hasModule: true,
      findings: [],
    });
  }, 30_000);

  test("check reports TypeScript typecheck errors and manifest findings with exit 1", async () => {
    const folder = join(work, "broken-mod");
    expect((await cli(["ui", "plugins", "new", folder, "--template", "module"])).code).toBe(0);
    writeFileSync(
      join(folder, "src", "index.tsx"),
      `import { defineUiModule } from "@agent-harness/ui-sdk";\nexport default defineUiModule((api) => { api.nonExistentMethod(); return null; });\n`,
    );
    const badTs = await cli(["ui", "plugins", "check", folder]);
    expect(badTs.code).toBe(1);
    expect(badTs.out).toContain("error TS2339");
    expect(badTs.out).toContain("available on UiPluginApi");

    const manifestOnly = join(work, "broken-manifest");
    expect((await cli(["ui", "plugins", "new", manifestOnly])).code).toBe(0);
    const manifestPath = join(manifestOnly, "ui.plugin.json");
    writeFileSync(manifestPath, readFileSync(manifestPath, "utf8").replace('"app.nav.item"', '"app.no.such.slot"'));
    const badManifest = await cli(["ui", "plugins", "check", manifestOnly, "--json"]);
    expect(badManifest.code).toBe(1);
    const result = badManifest.json() as { ok: boolean; findings: { level: string; path: string; text: string }[] };
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toMatchObject({ level: "error", path: "ui.plugin.json" });
  }, 30_000);

  test("install and validate auto-build module source out of the box before calling the server", async () => {
    const folder = join(work, "fresh-mod");
    expect((await cli(["ui", "plugins", "new", folder, "--template", "module"])).code).toBe(0);
    expect(existsSync(join(folder, "module.js"))).toBe(false);

    const valRun = await cli(["ui", "plugins", "validate", folder, ...SERVER], {
      script: {
        "ui.plugins.validate": () => {
          expect(existsSync(join(folder, "module.js"))).toBe(true);
          return { ok: true, problems: [], plugin: "fresh-mod", version: "0.1.0", entries: [], hasModule: true };
        },
      },
    });
    expect(valRun.code).toBe(0);

    rmSync(join(folder, "module.js"));
    const instRun = await cli(["ui", "plugins", "install", folder, ...SERVER], {
      script: {
        "ui.plugins.install": () => {
          expect(existsSync(join(folder, "module.js"))).toBe(true);
          return { application: "applied", plugin: "fresh-mod", version: "0.1.0" };
        },
      },
    });
    expect(instRun.code).toBe(0);
  }, 30_000);

  test.each([
    { label: "defaults to preview when not yet installed", currentStatus: null, flags: [] as string[], expectedStatus: "preview" },
    { label: "preserves active status on re-apply", currentStatus: "active", flags: [] as string[], expectedStatus: "active" },
    { label: "keeps preview when installed as preview", currentStatus: "preview", flags: [] as string[], expectedStatus: "preview" },
    { label: "respects --preview even when already active", currentStatus: "active", flags: ["--preview"], expectedStatus: "preview" },
    { label: "respects --active when not yet active", currentStatus: "preview", flags: ["--active"], expectedStatus: "active" },
  ])("apply $label", async ({ currentStatus, flags, expectedStatus }) => {
    const folder = join(work, "apply-demo");
    expect((await cli(["ui", "plugins", "new", folder])).code).toBe(0);
    const items = currentStatus === null ? [] : [{ ...listed.items[0]!, id: "apply-demo", status: currentStatus }];
    const run = await cli(["ui", "plugins", "apply", folder, ...flags, ...SERVER], {
      script: {
        "ui.plugins.list": { items },
        "ui.plugins.install": { application: "applied", plugin: "apply-demo", version: "0.1.0" },
      },
    });
    expect(run.code).toBe(0);
    const installCall = run.fake.calls.find((call) => call.method === "ui.plugins.install");
    expect(installCall?.params).toEqual({ path: folder, status: expectedStatus });
  });

  test("watch ignores generated module.js / module.css outputs and applies real edits until aborted", async () => {
    expect(
      [
        ["module.js", true],
        ["module.css", true],
        ["./module.js", true],
        [".status", true],
        [".agh-ui-new-123/ui.plugin.json", true],
        ["ui.plugin.json", false],
        ["src/index.tsx", false],
        ["src/components/Panel.tsx", false],
      ].map(([path, expected]) => [path, isIgnoredUiPluginWatchPath(path as string) === expected]),
    ).toEqual([
      ["module.js", true],
      ["module.css", true],
      ["./module.js", true],
      [".status", true],
      [".agh-ui-new-123/ui.plugin.json", true],
      ["ui.plugin.json", true],
      ["src/index.tsx", true],
      ["src/components/Panel.tsx", true],
    ]);

    const folder = join(work, "watched");
    expect((await cli(["ui", "plugins", "new", folder])).code).toBe(0);
    const controller = new AbortController();
    const lines: string[] = [];
    let installs = 0;
    const watching = cli(["ui", "plugins", "watch", folder, "--active", ...SERVER], {
      signal: controller.signal,
      onStdout: (text) => lines.push(text),
      script: {
        "ui.plugins.install": () => {
          installs += 1;
          writeFileSync(join(folder, "module.js"), `export default ${installs};\n`);
          return { application: "applied", plugin: "watched", version: "0.1.0" };
        },
      },
    });

    await until(() => installs === 1, "initial watch apply");
    await new Promise((done) => setTimeout(done, 300));
    expect(installs).toBe(1);

    const manifestPath = join(folder, "ui.plugin.json");
    writeFileSync(manifestPath, readFileSync(manifestPath, "utf8").replace('"0.1.0"', '"0.1.1"'));
    await until(() => installs >= 2, "debounced watch apply on manifest edit");

    controller.abort();
    const done = await watching;
    expect(done.code).toBe(130);
    expect(lines.join("")).toContain("applied watched 0.1.0 (active, initial)");
  });

  test("end-to-end with --local host: new --template module -> apply --active -> re-apply preserves active and reseals integrity", async () => {
    const liveDir = join(work, "live-plugins");
    mkdirSync(liveDir);
    const dbSlash = work.replaceAll("\\", "/");
    const pluginsFile = join(work, "plugins.yaml");
    writeFileSync(
      pluginsFile,
      `plugins:\n  - { id: clock, module: "@agent-harness/plugin-clock/System" }\n  - { id: storage, module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql:${dbSlash}/ui.db" } }\n  - { id: models, module: "@agent-harness/plugin-models/Inline" }\n  - { id: fake, module: "@agent-harness/plugin-providers/Fake", options: { replies: ["ok"], cycle: true } }\n  - { id: own, module: "@agent-harness/plugin-harnesses/AgentHarness" }\n  - { id: router, module: "@agent-harness/plugin-harnesses/Router" }\n  - { id: ui-plugins, module: "@agent-harness/plugin-ui/Plugins", options: { directory: "${liveDir.replaceAll("\\", "/")}", create: true } }\n`,
    );
    const localFlags = ["--local", "--plugins", pluginsFile, "--agent-model", "fake:scripted", "--files", join(work, "files")];
    const beforeLive = process.env[UI_PLUGINS_DIR_ENV];
    process.env[UI_PLUGINS_DIR_ENV] = liveDir;
    try {
      const folder = join(work, "live-ext");
      expect((await cli(["ui", "plugins", "new", folder, "--template", "module"], { env: { [UI_PLUGINS_DIR_ENV]: liveDir } })).code).toBe(0);

      const first = await cli(["ui", "plugins", "apply", folder, "--active", ...localFlags, "--json"], {
        real: true,
        env: { [UI_PLUGINS_DIR_ENV]: liveDir },
      });
      expect(first.code).toBe(0);
      expect(first.json()).toMatchObject({ application: "applied", plugin: "live-ext", status: "active" });
      const firstIntegrity = (JSON.parse(readFileSync(join(liveDir, "live-ext", "ui.plugin.json"), "utf8")) as { integrity: string }).integrity;
      expect(firstIntegrity).toStartWith("sha256:");

      const srcFile = join(folder, "src", "index.tsx");
      writeFileSync(srcFile, readFileSync(srcFile, "utf8").replace("Say hello", "Say updated hello"));

      const second = await cli(["ui", "plugins", "apply", folder, ...localFlags, "--json"], {
        real: true,
        env: { [UI_PLUGINS_DIR_ENV]: liveDir },
      });
      expect(second.code).toBe(0);
      expect(second.json()).toMatchObject({ application: "applied", plugin: "live-ext", status: "active" });
      const secondIntegrity = (JSON.parse(readFileSync(join(liveDir, "live-ext", "ui.plugin.json"), "utf8")) as { integrity: string }).integrity;
      expect(secondIntegrity).toStartWith("sha256:");
      expect(secondIntegrity).not.toBe(firstIntegrity);
      expect(readFileSync(join(liveDir, "live-ext", "module.js"), "utf8")).toContain("Say updated hello");
    } finally {
      if (beforeLive === undefined) {
        delete process.env[UI_PLUGINS_DIR_ENV];
      } else {
        process.env[UI_PLUGINS_DIR_ENV] = beforeLive;
      }
    }
  }, 60_000);
});
