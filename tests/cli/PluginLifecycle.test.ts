import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { bootHarness } from "@agent-harness/kernel";

import { runRelease as releaseSdk } from "../../scripts/PluginSdkRelease";
import { cli } from "./Support";

const REPO = resolve(import.meta.dir, "..", "..");
const SCOPE = `@${HARNESS_NAME}`;
const PLUGIN_SDK = `${SCOPE}/plugin-sdk`;
const extraTemps: string[] = [];
let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agha-cli-plugin-lifecycle-"));
});

afterEach(() => {
  for (const dir of [work, ...extraTemps.splice(0)]) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
    }
  }
});

function link(target: string, destination: string): void {
  mkdirSync(resolve(destination, ".."), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

async function scaffold(name = "hello"): Promise<string> {
  const target = join(work, name);
  const run = await cli(["plugin", "create", target]);
  expect(run.code, run.err).toBe(0);
  return target;
}

function editJson(path: string, change: (value: Record<string, unknown>) => void): void {
  const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  change(value);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function captureStdout(): { readonly text: () => string; stop(): void } {
  const stdout = process.stdout as { write: unknown };
  const original = stdout.write;
  let raw = "";
  stdout.write = (chunk: unknown): boolean => {
    raw += String(chunk);
    return true;
  };
  return {
    text: () => raw,
    stop: () => {
      stdout.write = original;
    },
  };
}

describe("plugin build", () => {
  test("validates then builds a release folder with hashes and leaves no staging folder", async () => {
    const target = await scaffold();
    const run = await cli(["plugin", "build", target, "--json"]);
    expect(run.code, run.err).toBe(0);
    expect(run.err).toBe("");
    expect(run.fake.calls).toEqual([]);
    const answer = run.json() as { ok: boolean; id: string; out: string; files: { name: string; sha256: string }[] };
    const out = join(target, "dist", "plugins", "hello");
    expect(answer).toMatchObject({ ok: true, id: "hello", out });
    expect(answer.files.map((file) => file.name).sort()).toEqual(["index.js", "plugin.json"]);
    for (const file of answer.files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(existsSync(join(out, file.name))).toBe(true);
    }
    expect(readdirSync(join(target, "dist", "plugins"))).toEqual(["hello"]);
    const manifest = JSON.parse(readFileSync(join(out, "plugin.json"), "utf8")) as { entry: string; id: string };
    expect(manifest).toMatchObject({ id: "hello", entry: "index.js" });
    const human = await cli(["plugin", "build", target]);
    expect(human.code).toBe(0);
    expect(human.out).toContain("built hello ->");
    expect(human.out).toContain("index.js");
  });

  test("a lint finding stops the build before any output folder is made", async () => {
    const target = await scaffold();
    editJson(join(target, "plugin.json"), (manifest) => void (manifest["id"] = "other"));
    const run = await cli(["plugin", "build", target, "--json"]);
    expect(run.code).toBe(1);
    const answer = run.json() as { ok: boolean; diagnostics: { rule: string }[] };
    expect(answer.ok).toBe(false);
    expect(answer.diagnostics.map((diagnostic) => diagnostic.rule)).toContain("identity-id");
    expect(existsSync(join(target, "dist"))).toBe(false);
  });

  test("a later build failure keeps the previous release and removes staging", async () => {
    const target = await scaffold();
    expect((await cli(["plugin", "build", target])).code).toBe(0);
    const release = join(target, "dist", "plugins", "hello");
    const before = readFileSync(join(release, "index.js"), "utf8");
    writeFileSync(join(target, "src", "index.ts"), 'export default { name: "hello", apply() { syntax error here } };\n');
    const failed = await cli(["plugin", "build", target, "--json"]);
    expect(failed.code).toBe(1);
    const answer = failed.json() as { ok: boolean; error: string };
    expect(answer.ok).toBe(false);
    expect(answer.error.length).toBeGreaterThan(0);
    expect(readFileSync(join(release, "index.js"), "utf8")).toBe(before);
    expect(readdirSync(join(target, "dist", "plugins"))).toEqual(["hello"]);
  });

  test("refuses an output that would replace the plugin source folder", async () => {
    const target = await scaffold();
    const before = readFileSync(join(target, "plugin.json"), "utf8");
    const run = await cli(["plugin", "build", target, "--out", work]);
    expect(run.code).toBe(2);
    expect(run.err).toContain("would be or contain the plugin source folder");
    expect(readFileSync(join(target, "plugin.json"), "utf8")).toBe(before);
  });
});

describe("plugin test", () => {
  test("mounts the plugin in a disposable kernel, runs apply and disposes its effects", async () => {
    const target = await scaffold();
    const applied = join(work, "applied.txt");
    const cleaned = join(work, "cleaned.txt");
    writeFileSync(
      join(target, "src", "index.ts"),
      [
        'import { writeFileSync } from "node:fs";',
        `const applied = ${JSON.stringify(applied)};`,
        `const cleaned = ${JSON.stringify(cleaned)};`,
        "export default {",
        '  name: "hello",',
        "  capabilities: [],",
        "  apply(ctx: { effect(fn: () => () => void): void }) {",
        '    writeFileSync(applied, "applied");',
        '    ctx.effect(() => () => writeFileSync(cleaned, "cleaned"));',
        "  },",
        "};",
        "",
      ].join("\n"),
    );
    const run = await cli(["plugin", "test", target, "--json"]);
    expect(run.code, run.err).toBe(0);
    expect(run.err).toBe("");
    expect(run.fake.calls).toEqual([]);
    expect(run.json()).toEqual({
      ok: true,
      folder: target,
      id: "hello",
      entry: "src/index.ts",
      status: "active",
      provides: [],
      grants: [],
      disposed: true,
    });
    expect(readFileSync(applied, "utf8")).toBe("applied");
    expect(readFileSync(cleaned, "utf8")).toBe("cleaned");
    const human = await cli(["plugin", "test", target]);
    expect(human.code).toBe(0);
    expect(human.out).toMatch(/status:\s+active/);
    expect(human.out).toMatch(/disposed:\s+true/);
  });

  test("validation runs before plugin code and a finding prevents execution", async () => {
    const target = await scaffold();
    const marker = join(work, "should-not-exist.txt");
    writeFileSync(
      join(target, "src", "index.ts"),
      `import { writeFileSync } from "node:fs";\nexport default { name: "hello", apply() { writeFileSync(${JSON.stringify(marker)}, "ran"); } };\n`,
    );
    editJson(join(target, "plugin.json"), (manifest) => void (manifest["id"] = "other"));
    const run = await cli(["plugin", "test", target, "--json"]);
    expect(run.code).toBe(1);
    expect((run.json() as { diagnostics: { rule: string }[] }).diagnostics.map((diagnostic) => diagnostic.rule)).toContain("identity-id");
    expect(existsSync(marker)).toBe(false);
  });

  test("a failing plugin reports bounded safe output, suppresses its stdio and disposes", async () => {
    const target = await scaffold();
    const cleaned = join(work, "cleaned-after-failure.txt");
    writeFileSync(
      join(target, "src", "index.ts"),
      [
        'import { writeFileSync } from "node:fs";',
        `const cleaned = ${JSON.stringify(cleaned)};`,
        "export default {",
        '  name: "hello",',
        "  capabilities: [],",
        "  apply(ctx: { effect(fn: () => () => void): void }) {",
        '    ctx.effect(() => () => writeFileSync(cleaned, "cleaned"));',
        '    console.log("PLUGIN_STDOUT_NOISE");',
        '    process.stderr.write("PLUGIN_STDERR_NOISE\\n");',
        `    throw new Error("boom " + "x".repeat(2000) + "\\n\\u001b[31mred");`,
        "  },",
        "};",
        "",
      ].join("\n"),
    );
    const capture = captureStdout();
    let run;
    try {
      run = await cli(["plugin", "test", target, "--json"]);
    } finally {
      capture.stop();
    }
    expect(run.code).toBe(1);
    expect(capture.text()).not.toContain("PLUGIN_STDOUT_NOISE");
    expect(capture.text()).not.toContain("PLUGIN_STDERR_NOISE");
    const answer = run.json() as { ok: boolean; status: string; disposed: boolean; error: string };
    expect(answer.ok).toBe(false);
    expect(answer.status).toBe("failed");
    expect(answer.disposed).toBe(true);
    expect(answer.error.length).toBeLessThanOrEqual(240);
    expect(answer.error).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(readFileSync(cleaned, "utf8")).toBe("cleaned");
  });
});

describe("plugin test capability consent", () => {
  async function capable(name: string, marker?: string): Promise<string> {
    const target = await scaffold(name);
    editJson(join(target, "plugin.json"), (manifest) => void (manifest["capabilities"] = ["contribute_tools"]));
    writeFileSync(
      join(target, "src", "index.ts"),
      [
        ...(marker === undefined ? [] : ['import { writeFileSync } from "node:fs";', `const marker = ${JSON.stringify(marker)};`]),
        "export default {",
        `  name: ${JSON.stringify(name)},`,
        '  inject: ["tools"],',
        '  capabilities: ["contribute_tools"],',
        "  apply(ctx) {",
        ...(marker === undefined ? [] : ['    writeFileSync(marker, "applied");']),
        '    ctx.tools.register("cap-tool", { name: "cap-tool" }, ctx);',
        "  },",
        "};",
        "",
      ].join("\n"),
    );
    return target;
  }

  test("default closed: an unconsented declared capability is refused and nothing is persisted", async () => {
    const target = await capable("capable");
    const run = await cli(["plugin", "test", target, "--json"]);
    expect(run.code).toBe(1);
    const answer = run.json() as { ok: boolean; status: string; grants: string[]; disposed: boolean; error: string };
    expect(answer).toMatchObject({ ok: false, status: "failed", grants: [], disposed: true });
    expect(answer.error).toContain('no grant for capability "contribute_tools"');
    expect(existsSync(join(target, "dist"))).toBe(false);
  });

  test("--grant consents once to a declared capability for this disposable run only", async () => {
    const target = await capable("capable");
    const run = await cli(["plugin", "test", target, "--grant", "contribute_tools", "--json"]);
    expect(run.code, run.err || run.out).toBe(0);
    expect(run.json()).toMatchObject({ ok: true, status: "active", grants: ["contribute_tools"], disposed: true });
    expect(readdirSync(target).sort()).toEqual(["package.json", "plugin.json", "src", "tsconfig.json"]);
  });

  test.each([
    { label: "a capability the plugin does not declare", grant: "contribute_skills", message: "not declared by plugin" },
    { label: "an unknown capability", grant: "nope", message: "not a valid capability" },
  ])("--grant refuses $label before executing the plugin", async ({ grant, message }) => {
    const marker = join(work, `not-${grant}.txt`);
    const target = await capable("capable", marker);
    const run = await cli(["plugin", "test", target, "--grant", grant]);
    expect(run.code).toBe(2);
    expect(run.err).toContain(message);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("offline scaffold end-to-end against the released SDK", () => {
  test("create, validate, build and test an external plugin importing definePlugin from the released SDK", async () => {
    const sdkDir = mkdtempSync(join(tmpdir(), "agha-plugin-released-sdk-"));
    extraTemps.push(sdkDir);
    await releaseSdk(sdkDir, () => {});
    for (const name of ["@deepseek-ai/cordis", "zod", "@modelcontextprotocol/sdk"]) {
      const source = join(REPO, "node_modules", ...name.split("/"));
      if (existsSync(source)) {
        link(source, join(sdkDir, "node_modules", ...name.split("/")));
      }
    }
    const target = await scaffold("sdk-plugin");
    link(sdkDir, join(target, "node_modules", SCOPE, "plugin-sdk"));
    const cleaned = join(work, "sdk-cleaned.txt");
    writeFileSync(
      join(target, "src", "index.ts"),
      [
        'import { writeFileSync } from "node:fs";',
        `import { definePlugin } from ${JSON.stringify(PLUGIN_SDK)};`,
        `const cleaned = ${JSON.stringify(cleaned)};`,
        'export default definePlugin({ name: "sdk-plugin", capabilities: [], apply(ctx) {',
        '  ctx.effect(() => () => writeFileSync(cleaned, "cleaned"));',
        "} });",
        "",
      ].join("\n"),
    );
    const validated = await cli(["plugin", "validate", target, "--json"]);
    expect(validated.code, validated.err || validated.out).toBe(0);
    const built = await cli(["plugin", "build", target, "--json"]);
    expect(built.code, built.err || built.out).toBe(0);
    const releaseDir = join(target, "dist", "plugins", "sdk-plugin");
    const releaseEntry = join(releaseDir, "index.js");
    expect(readFileSync(releaseEntry, "utf8")).toContain(PLUGIN_SDK);
    const tested = await cli(["plugin", "test", target, "--json"]);
    expect(tested.code, tested.err || tested.out).toBe(0);
    expect(tested.json()).toMatchObject({ ok: true, id: "sdk-plugin", status: "active", disposed: true });
    expect(readFileSync(cleaned, "utf8")).toBe("cleaned");
    const kernel = await bootHarness({ plugins: [{ id: "sdk-plugin", module: releaseEntry }] });
    try {
      expect(kernel.snapshot().plugins.map((plugin) => [plugin.id, plugin.status])).toEqual([["sdk-plugin", "active"]]);
    } finally {
      await kernel.dispose();
    }
    expect(kernel.snapshot().plugins).toEqual([]);
  }, 120_000);
});
