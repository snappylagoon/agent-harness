import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { MANAGED_WORKSPACE_INVENTORY_PATHS, managedWorkspaceInventory, managedWorkspaceKey } from "@agent-harness/app-scripts/ManagedWorkspaceInventory";

const ROOT = join(import.meta.dir, "..", "..");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, path: string, text = "{}\n"): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "managed-workspace-inventory-"));
  dirs.push(root);
  const init = Bun.spawnSync(["git", "init", "-q"], { cwd: root, timeout: 10_000, windowsHide: true });
  if (init.exitCode !== 0) throw new Error(`git init failed: ${init.stderr.toString()}`);
  write(root, "tsconfig.base.json", '{"compilerOptions": {}}\n');
  write(root, "tsconfig.json");
  write(root, "package.json");
  write(root, "apps/app/package.json");
  write(root, "packages/core/package.json");
  write(root, "sdks/sdk/package.json");
  write(root, "plugins/clock/package.json");
  write(root, "tooling/lint/package.json");
  return root;
}

describe("the managed desktop workspace inventory", () => {
  test("declares every workspace root and the root tsconfig.base.json", () => {
    expect(MANAGED_WORKSPACE_INVENTORY_PATHS).toEqual(expect.arrayContaining(["apps", "packages", "sdks", "plugins", "tooling", "tsconfig.base.json"]));
    const inventory = managedWorkspaceInventory(ROOT);
    expect(inventory).toContain("tsconfig.base.json");
    expect(inventory).toEqual(expect.arrayContaining([
      `sdks/${HARNESS_NAME}-client-sdk/package.json`,
      `sdks/${HARNESS_NAME}-plugin-sdk/package.json`,
      `sdks/${HARNESS_NAME}-ui-sdk/package.json`,
      "tooling/plugin-lint/package.json",
    ]));
  });

  test.each([
    ["apps", "apps/app/package.json"],
    ["packages", "packages/core/package.json"],
    ["sdks", "sdks/sdk/package.json"],
    ["plugins", "plugins/clock/package.json"],
    ["tooling", "tooling/lint/package.json"],
  ])("tracks a new file under %s and invalidates the workspace key", (rootName, existing) => {
    const root = fixture();
    const beforeInventory = managedWorkspaceInventory(root);
    expect(beforeInventory).toContain(existing);
    const beforeKey = managedWorkspaceKey(root, beforeInventory);
    write(root, `${rootName}/added/src/index.ts`, "export {};\n");
    const afterInventory = managedWorkspaceInventory(root);
    expect(afterInventory).toContain(`${rootName}/added/src/index.ts`);
    expect(managedWorkspaceKey(root, afterInventory)).not.toBe(beforeKey);
  });

  test("invalidates the workspace key when the root tsconfig.base.json changes", () => {
    const root = fixture();
    const inventory = managedWorkspaceInventory(root);
    const beforeKey = managedWorkspaceKey(root, inventory);
    write(root, "tsconfig.base.json", '{"compilerOptions": {"strict": true}}\n');
    expect(managedWorkspaceInventory(root)).toEqual(inventory);
    expect(managedWorkspaceKey(root, inventory)).not.toBe(beforeKey);
  });

  test("refuses a folder git cannot inspect", () => {
    const root = mkdtempSync(join(tmpdir(), "managed-workspace-inventory-"));
    dirs.push(root);
    expect(() => managedWorkspaceInventory(root)).toThrow("managed_cache_workspace_unavailable");
  });
});
