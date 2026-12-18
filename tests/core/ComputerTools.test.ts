import { expect, test } from "bun:test";
import { BROWSER_SKILL, BROWSER_TOOL_NAMES, COMPUTER_DRIVE_REACHABLE, COMPUTER_SKILL, COMPUTER_TOOL_NAMES, SKILL_TURN_TOOLS } from "@agent-harness/core";

test("the computer skill is named computer-requests", () => {
  expect(COMPUTER_SKILL).toBe("computer-requests");
});
test("there are eight computer tool names", () => {
  expect(COMPUTER_TOOL_NAMES).toHaveLength(8);
  expect(new Set(COMPUTER_TOOL_NAMES).size).toBe(8);
});
test.each([...COMPUTER_TOOL_NAMES])("%s is computer_ plus snake_case", name => {
  expect(name).toMatch(/^computer_[a-z]+$/);
});
test("one record holds the turn tools of both skills", () => {
  expect(SKILL_TURN_TOOLS).toEqual({ [BROWSER_SKILL]: BROWSER_TOOL_NAMES, [COMPUTER_SKILL]: COMPUTER_TOOL_NAMES });
});
test("drive mode is not reachable until the stop control exists", () => {
  expect(COMPUTER_DRIVE_REACHABLE).toBe(false);
});
