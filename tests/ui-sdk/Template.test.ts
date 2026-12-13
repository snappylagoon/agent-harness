import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { UI_SDK_DIR_ENV, uiModuleBuildCli, uiModuleTemplateDir, uiSdkIndexSource } from "@agent-harness/ui-sdk/Template";

describe("the module template", () => {
  test("its manifest parses with one module entry and its source file exists", () => {
    const manifest = JSON.parse(readFileSync(join(uiModuleTemplateDir(), "ui.plugin.json"), "utf8")) as { entries: { kind: string; slot: string }[] };
    expect(manifest.entries.map((entry) => [entry.kind, entry.slot])).toEqual([["module", "app.sidebar.right"]]);
    expect(existsSync(join(uiModuleTemplateDir(), "src", "index.tsx"))).toBe(true);
    expect(JSON.parse(readFileSync(join(uiModuleTemplateDir(), "package.json"), "utf8")).dependencies["@agent-harness/ui-sdk"]).toBeDefined();
  });
});

test("AGENT_HARNESS_UI_SDK_DIR names the SDK folder a compiled sidecar reads the template and the build script from", () => {
  const before = process.env[UI_SDK_DIR_ENV];
  process.env[UI_SDK_DIR_ENV] = "/opt/sdk";
  try {
    expect([uiModuleTemplateDir(), uiModuleBuildCli()].map((path) => path.replaceAll("\\", "/"))).toEqual(["/opt/sdk/templates/module", "/opt/sdk/src/BuildCli.ts"]);
    expect(uiSdkIndexSource().replaceAll("\\", "/")).toBe("/opt/sdk/src/index.ts");
  } finally {
    if (before === undefined) delete process.env[UI_SDK_DIR_ENV];
    else process.env[UI_SDK_DIR_ENV] = before;
  }
});
