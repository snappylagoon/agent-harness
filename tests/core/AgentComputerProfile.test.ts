import { expect, test } from "bun:test";

import { parseAgentYaml } from "@agent-harness/core";

const MINIMAL = `
version: 1
agent: code-reviewer
description: Reviews a diff
instructions: Report each problem with file and line.
`;

test("computer_profile is trimmed and kept", () => {
  const result = parseAgentYaml(`${MINIMAL}computer_profile: "  Editors  "\n`);
  expect(result.ok && result.definition.computer_profile).toBe("Editors");
});

test("an agent without computer_profile leaves it undefined", () => {
  const result = parseAgentYaml(MINIMAL);
  expect(result.ok && result.definition.computer_profile).toBeUndefined();
});

test.each([
  ["blank", `${MINIMAL}computer_profile: "  "\n`],
  ["over 80 characters", `${MINIMAL}computer_profile: ${"x".repeat(81)}\n`],
])("a computer_profile that is %s is refused", (_name, text) => {
  const result = parseAgentYaml(text);
  expect(!result.ok && result.errors.map((error) => error.path)).toContain("computer_profile");
});
