import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ENGINE_PACKAGES, packageEngine, planEngine } from "../../scripts/PackageEngine";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const put = (root: string, name: string, files: readonly string[]): void => {
  const dir = join(root, "node_modules", ...name.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name }));
  for (const file of files) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), "x");
  }
};

/** A fake repository whose packages/host sees a flat node_modules with the engine of the target. */
const fake = (target: string, skip: readonly string[] = []): string => {
  const root = mkdtempSync(join(tmpdir(), "engine-"));
  roots.push(root);
  mkdirSync(join(root, "packages/host"), { recursive: true });
  const native = target.startsWith("darwin") ? "libtranscribe.dylib" : target.startsWith("win32") ? "transcribe.dll" : "libtranscribe.so";
  const items: [string, string[]][] = [
    ["transcribe-cpp", ["dist/index.js"]],
    ["koffi", ["index.js"]],
    [`@koromix/koffi-${target}`, [`${target.replace("-", "_")}/koffi.node`]],
    [ENGINE_PACKAGES[target]!, [native, "licenses/NOTICE"]],
  ];
  for (const [name, files] of items) if (!skip.includes(name)) put(root, name, files);
  return root;
};

describe("package the speech engine", () => {
  test.each(Object.keys(ENGINE_PACKAGES))("%s: copies the binding, addon and native libraries with their licenses", async (target) => {
    const root = fake(target);
    const out = join(root, "out");
    const folder = await packageEngine(root, out, target, ENGINE_PACKAGES, null);
    expect(folder).toBe(join(out, "speech-engine", target));
    for (const name of ["transcribe-cpp", "koffi"]) {
      expect(existsSync(join(folder!, "node_modules", ...name.split("/"), "package.json"))).toBe(true);
    }
    const addon = target.startsWith("win32") ? join(folder!, "native/koffi") : join(folder!, "node_modules", "@koromix", `koffi-${target}`);
    expect(existsSync(join(addon, target.replace("-", "_"), "koffi.node"))).toBe(true);
    const native = target.startsWith("win32") ? join(folder!, "native") : join(folder!, "node_modules", ...ENGINE_PACKAGES[target]!.split("/"));
    expect(existsSync(join(native, "package.json"))).toBe(true);
    expect(existsSync(join(native, "licenses/NOTICE"))).toBe(true);
    if (target.startsWith("win32")) {
      expect(existsSync(join(native, "transcribe.dll"))).toBe(true);
      expect(existsSync(join(folder!, "node_modules", ...ENGINE_PACKAGES[target]!.split("/")))).toBe(false);
    }
  });

  test("bundles the worker to worker.js beside the tree", async () => {
    const root = fake("win32-x64");
    const entry = join(root, "Worker.ts");
    writeFileSync(entry, "console.log('worker');\n");
    const folder = await packageEngine(root, join(root, "out"), "win32-x64", ENGINE_PACKAGES, entry);
    expect(existsSync(join(folder!, "worker.js"))).toBe(true);
  });

  test.each([
    ["transcribe-cpp", "transcribe-cpp"],
    ["koffi", "koffi"],
    ["@koromix/koffi-linux-x64", "@koromix/koffi-linux-x64"],
    ["@transcribe-cpp/linux-x64-cpu-vulkan", "@transcribe-cpp/linux-x64-cpu-vulkan"],
  ])("a missing %s fails and names the package", async (skip, named) => {
    const root = fake("linux-x64", [skip]);
    await expect(packageEngine(root, join(root, "out"), "linux-x64", ENGINE_PACKAGES, null)).rejects.toThrow(named);
  });

  test("a package without its native file fails and names the file", () => {
    const root = fake("win32-x64");
    rmSync(join(root, "node_modules/@transcribe-cpp/win32-x64-cpu-vulkan/transcribe.dll"));
    expect(() => planEngine(root, "win32-x64")).toThrow("transcribe.dll");
  });

  test("win32-arm64 has no engine: nothing is written and nothing fails", async () => {
    const root = fake("win32-x64");
    const out = join(root, "out");
    expect(await packageEngine(root, out, "win32-arm64", ENGINE_PACKAGES, null)).toBeNull();
    expect(existsSync(out)).toBe(false);
  });
});
