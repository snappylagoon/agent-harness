import { describe, expect, test } from "bun:test";

import { UI_PROTECTED_BUILTINS, UI_SLOT_IDS } from "@agent-harness/protocol/wire";
import { uiPluginContractMarkdown, uiPluginDocTopics, uiPluginDocs } from "@agent-harness/plugin-ui/Docs";
import { UI_SDK_COMPONENTS } from "@agent-harness/ui-sdk/Components";


describe("uiPluginDocs", () => {
  test.each([
    ["slots", UI_SLOT_IDS.map((id) => `\`${id}\``)],
    ["api", ["UiPluginApi", "UiComposerApi", "PluginStore"]],
    ["components", [...UI_SDK_COMPONENTS]],
    ["slot:chat.composer", ["`chat.composer`", "Replaceable built-ins: yes", ...UI_PROTECTED_BUILTINS, 'template: "composer"']],
    ["example:composer", ["api.composer", '"slot": "chat.composer"']],
    ["slot:chat.composer", ['"kind": "module"']],
    ["slot:chat.composer.context_menu", ["Composer panel modules require contract 9", '"slot": "chat.composer.context_menu"', '"contract": 9', "api.composer"]],
    ["example:manifest", ["app.nav.item"]],
    ["example:app.nav.item", ['"slot": "app.nav.item"']],
  ])("topic %s", (topic, parts) => {
    const text = uiPluginDocs(topic);
    for (const part of parts) {
      expect(text).toContain(part);
    }
  });

  test.each([["slotz"], ["slot:nope.nothing"], ["example:compsoer"], [""]])("an unknown topic %p lists what is available", (topic) => {
    const text = uiPluginDocs(topic);
    expect(text).toContain("available: slots, api, components");
  });

  test("a near miss names the closest topic", () => {
    expect(uiPluginDocs("example:compsoer")).toContain('did you mean "example:composer"');
  });

  test("every listed topic answers with text, not the topic list", () => {
    for (const topic of uiPluginDocTopics()) {
      expect(uiPluginDocs(topic)).not.toContain("available:");
    }
  });

  test("the contract of a slot names the manifest contract it needs", () => {
    expect(uiPluginContractMarkdown("app.sidebar.right")).toContain("Manifest contract: 4");
  });
});
