import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { uiSdkDir } from "./support/Desktop";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORKSPACES = ["packages/*", "apps/*", "sdks/*", "plugins/*", "tooling/*"];

function fixture(path: string, name: string = "@agent-harness/ui-sdk"): string {
  const root = mkdtempSync(join(tmpdir(), "desktop-ui-sdk-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", private: true, workspaces: WORKSPACES }));
  const dir = join(root, path);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name }));
  return root;
}

describe("the desktop UI SDK directory", () => {
  test.each([
    ["legacy", "packages/ui-sdk"],
    ["consolidated", `sdks/${HARNESS_NAME}-ui-sdk`],
  ])("resolves AGENT_HARNESS_UI_SDK_DIR from the %s layout by manifest identity", (_layout, path) => {
    const root = fixture(path);
    expect(uiSdkDir(root)).toBe(resolve(root, path));
  });

  test("ignores a packages/ui-sdk folder that is not the UI SDK manifest", () => {
    const root = fixture("packages/ui-sdk", "@agent-harness/other");
    expect(() => uiSdkDir(root)).toThrow("@agent-harness/ui-sdk");
  });

  test("the repository UI SDK directory holds the @agent-harness/ui-sdk manifest", () => {
    const dir = uiSdkDir();
    expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name).toBe("@agent-harness/ui-sdk");
  });
});
