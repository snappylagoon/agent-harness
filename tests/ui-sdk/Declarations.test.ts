import { describe, expect, test } from "bun:test";
import { UI_SDK_COMPONENTS } from "../../packages/ui-sdk/src/Components";
import { uiSdkDeclarations } from "../../packages/ui-sdk/src/Declarations";
import { UI_SDK_DECLARATION_FILE } from "../../packages/ui-sdk/src/Template";

describe("uiSdkDeclarations", () => {
  const text = uiSdkDeclarations();

  test("names the declaration file and starts with the generated header", () => {
    expect(UI_SDK_DECLARATION_FILE).toBe("sdk.d.ts");
    expect(text.startsWith("// Generated from @agent-harness/ui-sdk; read only, do not edit")).toBe(true);
  });

  test.each(["composer", "chat", "store", "client", "navigate", "toast", "theme", "contract"])("declares the UiPluginApi member %s", (member) => {
    expect(text).toContain(member);
    expect(text).toContain("export type UiPluginApi");
  });

  test("declares every component exactly once and no runtime code", () => {
    for (const name of UI_SDK_COMPONENTS) {
      expect(text.split(`export declare const ${name}: UiComponent;`).length - 1).toBe(1);
    }
    expect(text).not.toContain("ui(");
    expect(text).not.toContain("__AGENT_HARNESS_UI__");
    expect(text).toContain("export declare const defineUiModule");
  });

  test("is syntactically valid", () => {
    const body = text.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(body.split("{").length).toBe(body.split("}").length);
    const result = new Bun.Transpiler({ loader: "ts" }).transformSync(text);
    expect(typeof result).toBe("string");
  });
});
