import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

describe.skipIf(process.platform !== "win32")("native desktop first-run data directory", () => {
  let build: string, binary: string;
  beforeAll(() => {
    const cache = resolve(import.meta.dir, "../../.cache");
    mkdirSync(cache, { recursive: true });
    build = mkdtempSync(join(cache, "desktop-data-native-"));
    binary = join(build, "data-probe.exe");
    const result = Bun.spawnSync(["rustc", "--edition", "2021", "tests/scripts/fixtures/DesktopDataDirectoryProbe.rs", "-o", binary],
      { timeout: 30000, windowsHide: true });
    if (result.exitCode !== 0) throw new Error(`Native data probe compilation failed or timed out: ${result.stderr.toString()}`);
  }, 35000);
  afterAll(() => { if (build) rmSync(build, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
  const fixture = () => mkdtempSync(join(build, "case-"));
  const probe = (cwd: string, data: string) => Bun.spawnSync([binary, data], { cwd, env: {}, timeout: 5000, windowsHide: true });

  test("creates nested missing directories under the validated existing ancestor", () => {
    const root = fixture(), data = join(root, "first-run", "nested", "data");
    expect(existsSync(data)).toBe(false);
    const result = probe(root, data);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim()).toBe("DATA_READY");
    expect(readdirSync(data)).toEqual([]);
    // The returned native pins are released on exit, so an ordinary second start is valid.
    expect(probe(root, data).exitCode).toBe(0);
  });

  test("an existing data directory preserves its contents", () => {
    const root = fixture(), data = join(root, "existing");
    mkdirSync(data);
    writeFileSync(join(data, "record"), "preserved");
    expect(probe(root, data).exitCode).toBe(0);
    expect(readFileSync(join(data, "record"), "utf8")).toBe("preserved");
  });

  for (const kind of ["relative", "parent traversal", "file ancestor"] as const) {
    test(`rejects ${kind} before creating any directories`, () => {
      const root = fixture();
      let data = "relative/missing";
      if (kind === "parent traversal") data = root + "/missing/../escape";
      if (kind === "file ancestor") { writeFileSync(join(root, "file"), "preserved"); data = join(root, "file", "child"); }
      expect(probe(root, data).exitCode).toBe(1);
      expect(readdirSync(root)).toEqual(kind === "file ancestor" ? ["file"] : []);
    });
  }

  for (const kind of ["existing junction", "junction ancestor", "dangling junction"] as const) {
    test(`rejects ${kind} without creating anything in its target`, () => {
      const root = fixture(), target = join(root, "target"), alias = join(root, "alias");
      mkdirSync(target);
      symlinkSync(target, alias, "junction");
      if (kind === "dangling junction") rmdirSync(target);
      const data = kind === "existing junction" ? alias : join(alias, "missing", "data");
      expect(probe(root, data).exitCode).toBe(1);
      if (kind === "dangling junction") expect(existsSync(target)).toBe(false);
      else expect(readdirSync(target)).toEqual([]);
    });
  }
});
