import { expect, test } from "bun:test";

import { COMPUTER_TOOL_NAMES } from "@agent-harness/core";
import { ComputerTool, computerToolDescriptions } from "@agent-harness/plugin-computer-tools";

// The tool names of core and the description keys of the plugin: all eight tools are described.

test("the description keys are exactly the core names", () => {
  expect(Object.keys(computerToolDescriptions).sort()).toEqual([...COMPUTER_TOOL_NAMES].sort());
});

test("every name of the plugin home is a core name", () => {
  expect(Object.values(ComputerTool).sort()).toEqual([...COMPUTER_TOOL_NAMES].sort());
});
