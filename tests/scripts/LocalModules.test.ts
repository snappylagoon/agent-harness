import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_PROFILE_ENV } from "../../apps/agent-harness-app/scripts/ModelSource";
import { activeLocalProfile, findLocalModules, localDigest, renderLocalModules, writeGeneratedLocalModules } from "../../scripts/LocalModules";

let root = "";
const env = { [MODEL_PROFILE_ENV]: "fixture" };
const modulePath = () => join(root, "local/profiles/fixture/modules/Echo.ts");
const pluginsPath = () => join(root, "local/profiles/fixture/plugins.yaml");

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "local-modules-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function fixture(): void {
  mkdirSync(join(root, "local/profiles/fixture/modules"), { recursive: true });
  writeFileSync(modulePath(), "export const echo = 1;\n");
  writeFileSync(pluginsPath(), "- id: fixture-echo\n");
}

describe("local modules", () => {
  test("the generated source has the @local key and imports the file", () => {
    fixture();
    const source = renderLocalModules(findLocalModules(root, "fixture"));
    expect(source).toContain("'@local/fixture/Echo'".replaceAll("'", '"'));
    expect(source).toContain(modulePath().replaceAll("\\", "/"));
  });

  test("no local folder: no profile, no modules, nothing written", () => {
    expect(activeLocalProfile(root, env)).toBeNull();
    expect(findLocalModules(root, "fixture")).toEqual([]);
    expect(writeGeneratedLocalModules(root, env)).toBeNull();
    expect(existsSync(join(root, "local"))).toBe(false);
  });

  test("a profile that exists only under config/profiles is not active", () => {
    mkdirSync(join(root, "config/profiles/fixture"), { recursive: true });
    expect(activeLocalProfile(root, env)).toBeNull();
  });

  test("the generated file is written for an active profile with modules", () => {
    fixture();
    const path = writeGeneratedLocalModules(root, env);
    expect(path).toBe(join(root, "local", ".generated", "LocalModules.ts"));
    expect(existsSync(path!)).toBe(true);
  });

  test("the digest is stable without changes", () => {
    fixture();
    expect(localDigest(root, env)).toBe(localDigest(root, env));
  });

  test.each([
    ["a module file", () => modulePath()],
    ["plugins.yaml", () => pluginsPath()],
  ])("the digest changes when %s changes", (_name, file) => {
    fixture();
    const before = localDigest(root, env);
    writeFileSync(file(), "changed\n");
    expect(localDigest(root, env)).not.toBe(before);
  });
});
