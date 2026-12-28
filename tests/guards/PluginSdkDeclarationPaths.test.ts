import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { resolveSdkRoot } from "../../scripts/PluginSdkPaths";

const REPO = resolve(import.meta.dir, "../..");
const SDK = resolveSdkRoot("plugin", REPO);
const PLUGIN_SDK_DIR = `sdks/${HARNESS_NAME}-plugin-sdk` as const;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function link(target: string, destination: string): void {
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

function wave5Fixture(layout: "packages/plugin-sdk" | typeof PLUGIN_SDK_DIR): string {
  const root = mkdtempSync(join(tmpdir(), "plugin-sdk-wave5-"));
  roots.push(root);
  link(join(REPO, "node_modules"), join(root, "node_modules"));
  const sdk = join(root, layout);
  mkdirSync(join(sdk, "src"), { recursive: true });
  cpSync(join(SDK, "Wave5Declarations.ts"), join(sdk, "Wave5Declarations.ts"));
  writeFileSync(join(sdk, "src/Other.ts"), "export interface Other { readonly value: string; }\n");
  writeFileSync(
    join(sdk, "src/Wave5.ts"),
    `import type { ZodType } from "zod";
import type * as ZodCore from "zod/v4/core";
export interface FixtureContract {
  readonly other: import("./Other").Other;
  readonly schema?: ZodType;
  readonly core?: ZodCore.$ZodType;
  readonly fn: (value: string) => number;
}
`,
  );
  return join(sdk, "Wave5Declarations.ts");
}

describe("SDK declaration generation paths", () => {
  test.each(["packages/plugin-sdk", PLUGIN_SDK_DIR] as const)(
    "Wave 5 declarations resolve their authoring source from %s",
    async (layout) => {
      const modulePath = wave5Fixture(layout);
      const { wave5Declarations } = await import(pathToFileURL(modulePath).href) as {
        wave5Declarations: () => string;
      };
      const text = wave5Declarations();
      expect(text).toContain("export type FixtureContract");
      expect(text).toMatch(/readonly other: T\d+;/);
      expect(text).not.toContain("import(");
    },
    60_000,
  );

  test("Provider declarations resolve engine sources from the relocated SDK directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "plugin-sdk-provider-"));
    roots.push(root);
    link(join(REPO, "packages"), join(root, "packages"));
    link(join(REPO, "node_modules"), join(root, "node_modules"));
    const sdk = join(root, "sdks", `${HARNESS_NAME}-plugin-sdk`);
    mkdirSync(dirname(join(sdk, "ProviderDeclarations.ts")), { recursive: true });
    cpSync(join(SDK, "ProviderDeclarations.ts"), join(sdk, "ProviderDeclarations.ts"));
    const { providerDeclarations } = await import(pathToFileURL(join(sdk, "ProviderDeclarations.ts")).href) as {
      providerDeclarations: () => string;
    };
    const text = providerDeclarations();
    expect(text).toContain("export declare const AiTurnSchema");
    expect(text).toContain("export declare class ModelsRegistry");
  }, 60_000);
});
