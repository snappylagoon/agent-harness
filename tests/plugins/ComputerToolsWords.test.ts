import { expect, test } from "bun:test";

import { COMPUTER_TOOL_NAMES } from "@agent-harness/core";
import { ComputerTool, computerToolDescriptions } from "@agent-harness/plugin-computer-tools";

// The tool names of core and the description keys of the plugin. In step c2 only four of the eight tools are described (apps, attach, snapshot, close);
// the other four (click, type, key, screenshot) come in later steps. When they do, DESCRIBED becomes all of COMPUTER_TOOL_NAMES: this test is ready to grow.
const DESCRIBED = [ComputerTool.Apps, ComputerTool.Attach, ComputerTool.Snapshot, ComputerTool.Close];

test("the described tools are a subset of the core names and equal the description keys", () => {
  expect(DESCRIBED.every((name) => (COMPUTER_TOOL_NAMES as readonly string[]).includes(name))).toBe(true);
  expect(Object.keys(computerToolDescriptions).sort()).toEqual([...DESCRIBED].sort());
});

test("every name of the plugin home is a core name", () => {
  expect(Object.values(ComputerTool).sort()).toEqual([...COMPUTER_TOOL_NAMES].sort());
});
