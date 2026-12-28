import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { cli } from "./Support";

type Validation = {
  readonly ok: boolean;
  readonly folder: string;
  readonly hostVersion: string;
  readonly sdkVersion: string;
  readonly diagnostics: readonly { readonly rule: string; readonly file: string; readonly line: number; readonly specifier: string; readonly fix: string }[];
};

let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agha-cli-plugin-"));
});

afterEach(() => {
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
  }
});

async function created(name = "hello"): Promise<string> {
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

describe("plugin create", () => {
  test("scaffolds a minimal external plugin offline and leaves no server call or installed tree", async () => {
    const target = join(work, "hello");
    const run = await cli(["plugin", "create", target, "--json"]);
    expect(run.code).toBe(0);
    expect(run.err).toBe("");
    expect(run.fake.calls).toEqual([]);
    expect(run.json()).toEqual({
      folder: target,
      id: "hello",
      title: "Hello",
      files: ["package.json", "plugin.json", "src/index.ts", "tsconfig.json"],
    });
    expect(readdirSync(target).sort()).toEqual(["package.json", "plugin.json", "src", "tsconfig.json"]);
    expect(existsSync(join(target, "node_modules"))).toBe(false);
    const pkg = JSON.parse(readFileSync(join(target, "package.json"), "utf8")) as Record<string, unknown>;
    expect(pkg).toMatchObject({
      name: "plugin-hello",
      version: "0.1.0",
      type: "module",
      exports: { ".": "./src/index.ts" },
      peerDependencies: { "@agent-harness/plugin-sdk": "^0.1.0", "@deepseek-ai/cordis": "^4.1.0" },
    });
    const manifest = JSON.parse(readFileSync(join(target, "plugin.json"), "utf8")) as Record<string, unknown>;
    expect(manifest).toEqual({
      id: "hello",
      title: "Hello",
      description: "A minimal external Agent Harness plugin.",
      version: "0.1.0",
      category: "other",
      experimental: false,
      capabilities: [],
      entry: "src/index.ts",
    });
    expect(readFileSync(join(target, "src", "index.ts"), "utf8")).toContain('name: "hello"');
  });

  test("accepts an existing empty folder and a custom title, refusing a non-empty one without overwriting", async () => {
    const empty = join(work, "custom");
    mkdirSync(empty);
    const made = await cli(["plugin", "create", empty, "--title", "Custom Plugin"]);
    expect(made.code).toBe(0);
    expect(made.out).toContain("Custom Plugin");
    const manifest = JSON.parse(readFileSync(join(empty, "plugin.json"), "utf8")) as { title: string };
    expect(manifest.title).toBe("Custom Plugin");

    const taken = join(work, "taken");
    mkdirSync(taken);
    writeFileSync(join(taken, "keep.txt"), "kept");
    const refused = await cli(["plugin", "create", taken]);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("not empty");
    expect(readdirSync(taken)).toEqual(["keep.txt"]);
    expect(readFileSync(join(taken, "keep.txt"), "utf8")).toBe("kept");
  });

  test.each([
    { label: "a file destination", name: "file", setup: (target: string) => writeFileSync(target, "kept"), message: "not a folder" },
    { label: "an invalid plugin id", name: "Bad Id", setup: () => undefined, message: "not a plugin id" },
    { label: "a missing parent", name: join("missing", "child"), setup: () => undefined, message: "parent folder" },
  ])("refuses $label cleanly", async ({ name, setup, message }) => {
    const target = join(work, name);
    setup(target);
    const run = await cli(["plugin", "create", target]);
    expect(run.code).toBe(2);
    expect(run.err).toContain(message);
    if (name === "file") {
      expect(readFileSync(target, "utf8")).toBe("kept");
    } else {
      expect(existsSync(target)).toBe(false);
    }
  });
});

describe("plugin validate", () => {
  test("the fresh scaffold passes with no findings, offline", async () => {
    const target = await created();
    const run = await cli(["plugin", "validate", target, "--json"]);
    expect(run.code, run.err).toBe(0);
    expect(run.err).toBe("");
    expect(run.fake.calls).toEqual([]);
    expect(run.json()).toEqual({ ok: true, folder: target, hostVersion: "0.1.0", sdkVersion: "0.1.0", diagnostics: [] });
    const human = await cli(["plugin", "validate", target]);
    expect(human.code).toBe(0);
    expect(human.out).toContain(`${target}: no findings`);
  });

  test.each([
    {
      label: "a manifest identity mismatch through the manifest lint",
      mutate: (target: string) => editJson(join(target, "plugin.json"), (manifest) => void (manifest["id"] = "other")),
      rule: "identity-id",
    },
    {
      label: "a workspace dependency through the manifest lint",
      mutate: (target: string) => editJson(join(target, "package.json"), (pkg) => void (pkg["dependencies"] = { "@agent-harness/core": "workspace:*" })),
      rule: "workspace-protocol",
    },
    {
      label: "a missing export target through the plugin lint",
      mutate: (target: string) => editJson(join(target, "package.json"), (pkg) => void (pkg["exports"] = { ".": "./src/missing.ts" })),
      rule: "plugin-missing-export",
    },
    {
      label: "a source import outside the declared dependency policy through the plugin lint",
      mutate: (target: string) => writeFileSync(join(target, "src", "index.ts"), 'import { x } from "@agent-harness/core";\nexport default { name: "hello", apply() { void x; } };\n'),
      rule: "plugin-import-unresolved",
    },
  ])("reports $label with exit 1", async ({ mutate, rule }) => {
    const target = await created();
    mutate(target);
    const run = await cli(["plugin", "validate", target, "--json"]);
    expect(run.code).toBe(1);
    expect(run.err).toBe("");
    const answer = run.json() as Validation;
    expect(answer.ok).toBe(false);
    expect(answer.diagnostics.map((diagnostic) => diagnostic.rule)).toContain(rule);
    const human = await cli(["plugin", "validate", target]);
    expect(human.code).toBe(1);
    expect(human.out).toContain(rule);
    expect(human.out).toMatch(/\d+ findings?:/);
  });

  test.each([
    { label: "a missing package manifest", mutate: (target: string) => rmSync(join(target, "package.json")), rule: "package-missing" },
    { label: "unreadable package JSON", mutate: (target: string) => writeFileSync(join(target, "package.json"), "{"), rule: "package-json" },
  ])("reports $label without throwing", async ({ mutate, rule }) => {
    const target = await created();
    mutate(target);
    const run = await cli(["plugin", "validate", target, "--json"]);
    expect(run.code).toBe(1);
    expect((run.json() as Validation).diagnostics.map((diagnostic) => diagnostic.rule)).toContain(rule);
  });

  test("checks the SDK peer range against --sdk-version and the host default", async () => {
    const target = await created();
    editJson(join(target, "package.json"), (pkg) => void (pkg["peerDependencies"] = { "@agent-harness/plugin-sdk": "^9.0.0", "@deepseek-ai/cordis": "^4.1.0" }));
    const refused = await cli(["plugin", "validate", target, "--json"]);
    expect(refused.code).toBe(1);
    expect((refused.json() as Validation).diagnostics.map((diagnostic) => diagnostic.rule)).toContain("sdk-peer-incompatible");
    const accepted = await cli(["plugin", "validate", target, "--sdk-version", "9.0.0", "--json"]);
    expect(accepted.code, accepted.err).toBe(0);
    expect(accepted.json()).toMatchObject({ ok: true, hostVersion: "0.1.0", sdkVersion: "9.0.0", diagnostics: [] });
  });

  test("a missing folder is a usage error", async () => {
    const target = resolve(work, "missing");
    const run = await cli(["plugin", "validate", target]);
    expect(run.code).toBe(2);
    expect(run.err).toContain("is not a folder");
  });
});
