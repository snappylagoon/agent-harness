import { describe, expect, test } from "bun:test";

import { membersOfSdkType, sdkExportNames, sdkHint } from "@agent-harness/ui-sdk/Members";

describe("the SDK member lists", () => {
  test.each([
    ["UiPluginApi", ["composer", "chat", "contract", "client", "navigate", "toast", "theme", "store"]],
    ["UiComposerApi", ["sessionId", "send", "draft", "setDraft", "busy", "stop", "model", "attachments", "addAttachments", "removeAttachment"]],
    ["UiChatApi", ["items", "openSession", "back"]],
    ["UiPaneApi", ["id", "state", "setTitle", "close", "open"]],
    ["PluginStore", ["get", "set", "remove"]],
  ])("%s", (type, members) => {
    expect(membersOfSdkType(type)).toEqual(expect.arrayContaining(members));
  });

  test("a type the SDK does not export is null", () => {
    expect(membersOfSdkType("Nope")).toBeNull();
  });

  test("the exports hold the components and the helper", () => {
    expect(sdkExportNames()).toEqual(expect.arrayContaining(["Button", "Card", "defineUiModule"]));
  });
});

describe("the hint under a typecheck error", () => {
  test("a missing property lists the members of its SDK type", () => {
    const hint = sdkHint("src/index.tsx(3,9): error TS2339: Property 'compose' does not exist on type 'UiPluginApi'.");
    expect(hint).toStartWith("available on UiPluginApi: ");
    expect(hint).toContain("composer, chat");
  });

  test("a missing export lists the SDK exports", () => {
    expect(sdkHint("src/index.tsx(1,10): error TS2305: Module '\"@agent-harness/ui-sdk\"' has no exported member 'Buton'.")).toContain("Button");
  });

  test("an unrelated error has no hint", () => {
    expect(sdkHint("src/index.tsx(1,1): error TS2322: Type 'string' is not assignable to type 'number'.")).toBeNull();
  });
});
