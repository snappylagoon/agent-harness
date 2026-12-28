import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTIVE_MANAGED_DIRECTORY, pruneManagedGenerations, stageActiveManagedGeneration } from "@agent-harness/app-scripts/ManagedActiveResources";

let root: string | undefined;
afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

const first = "a".repeat(64);
const second = "b".repeat(64);

function cache(...versions: string[]): string {
  root = mkdtempSync(join(tmpdir(), "active-managed-"));
  for (const version of versions) {
    mkdirSync(join(root, version, "engine"), { recursive: true });
    writeFileSync(join(root, version, "engine", "script.js"), version);
  }
  return root;
}

test("staging a new generation copies its full tree and keeps older generations in the cache", () => {
  const root = cache(first, second);
  stageActiveManagedGeneration(root, { directory: first });
  const descriptor = { directory: second, version: 1 };
  stageActiveManagedGeneration(root, descriptor);

  const active = join(root, ACTIVE_MANAGED_DIRECTORY);
  expect(readdirSync(active).sort()).toEqual([second, "install.json"].sort());
  expect(JSON.parse(readFileSync(join(active, "install.json"), "utf8"))).toEqual(descriptor);
  expect(readFileSync(join(active, second, "engine", "script.js"), "utf8")).toBe(second);
  expect(readdirSync(root).sort()).toEqual([first, second, ACTIVE_MANAGED_DIRECTORY].sort());
});

test("an unavailable generation leaves the published generation intact", () => {
  const root = cache(first);
  stageActiveManagedGeneration(root, { directory: first });
  expect(() => stageActiveManagedGeneration(root, { directory: second })).toThrow();
  expect(readdirSync(join(root, ACTIVE_MANAGED_DIRECTORY)).sort()).toEqual([first, "install.json"].sort());
});

test("staging the same verified generation preserves its manifest timestamp", () => {
  const root = cache(first);
  const descriptor = { directory: first };
  stageActiveManagedGeneration(root, descriptor);
  const install = join(root, ACTIVE_MANAGED_DIRECTORY, "install.json");
  utimesSync(install, new Date(0), new Date(0));
  const timestamp = statSync(install).mtimeMs;
  stageActiveManagedGeneration(root, descriptor);
  expect(statSync(install).mtimeMs).toBe(timestamp);
  writeFileSync(join(root, ACTIVE_MANAGED_DIRECTORY, first, "engine", "script.js"), "damaged");
  stageActiveManagedGeneration(root, descriptor);
  expect(readFileSync(join(root, ACTIVE_MANAGED_DIRECTORY, first, "engine", "script.js"), "utf8")).toBe(first);
});

test("cleanup retains published, running and recent builds in both managed roots", () => {
  const native = cache();
  const names = Array.from("abcdef", letter => letter.repeat(64));
  const bases = ["resources/managed", "target/debug/managed"];
  for (const base of bases) {
    for (const [index, name] of names.entries()) {
      const dir = join(native, base, name);
      mkdirSync(join(dir, "runtime"), { recursive: true });
      writeFileSync(join(dir, "owner.exe"), "");
      writeFileSync(join(dir, "runtime/bun.exe"), "");
      utimesSync(dir, 100 + index, 100 + index);
    }
    mkdirSync(join(native, base, "build-cache"));
  }
  writeFileSync(join(native, bases[1]!, "install.json"), JSON.stringify({ directory: first }));
  expect(pruneManagedGenerations(native, new Set([second]))).toBe(2);
  for (const base of bases) {
    expect(readdirSync(join(native, base)).filter(name => name.length === 64).sort()).toEqual(names.filter(name => name !== names[2]));
    expect(statSync(join(native, base, "build-cache")).isDirectory()).toBe(true);
  }
});

test("preparation cache retains three complete entries and leaves scratch directories alone", () => {
  const native = cache();
  const slot = join(native, "resources/managed/build-cache/engine");
  for (const name of ["a", "b", "c", "d"]) {
    const dir = join(slot, name.repeat(64));
    mkdirSync(join(dir, "files"), { recursive: true });
    writeFileSync(join(dir, "receipt.json"), "{}");
  }
  mkdirSync(join(slot, "stage-unpublished"));
  expect(pruneManagedGenerations(native, new Set())).toBe(1);
  expect(readdirSync(slot)).toContain("stage-unpublished");
});
