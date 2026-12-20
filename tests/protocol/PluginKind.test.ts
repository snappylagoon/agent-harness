import { describe, expect, test } from "bun:test";

import { PluginCategory, PluginKind } from "@agent-harness/kernel";
import { PluginCategoryWire, PluginKindWire } from "@agent-harness/protocol/wire";

describe("plugin kind and category words", () => {
  test.each([
    ["kind", PluginKindWire, PluginKind],
    ["category", PluginCategoryWire, PluginCategory],
  ])("the wire %s equals the kernel's", (_name, wire, kernel) => {
    expect(wire).toEqual(kernel);
  });
});
