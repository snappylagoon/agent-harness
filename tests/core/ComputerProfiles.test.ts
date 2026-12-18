import { expect, test } from "bun:test";

import { ComputerAccessProfileMode, computerProfileSlug } from "@agent-harness/core";
import { computerProfileRevision } from "@agent-harness/core/ComputerProfileRevision";

const base = { name: "Editors", description: "text", mode: ComputerAccessProfileMode.AllowList, patterns: ["process:notepad.exe"] };

test.each([
  ["Text Editors!", "text-editors"],
  ["!!!", ""],
])("the slug of %j is %j", (name, slug) => {
  expect(computerProfileSlug(name)).toBe(slug);
});

test("the revision is 12 hex characters and moves only with the content", () => {
  const revision = computerProfileRevision(base);
  expect(revision).toMatch(/^[0-9a-f]{12}$/);
  expect(computerProfileRevision({ ...base })).toBe(revision);
  for (const changed of [{ name: "Other" }, { description: "x" }, { mode: ComputerAccessProfileMode.DenyList }, { patterns: ["process:calc.exe"] }]) {
    expect(computerProfileRevision({ ...base, ...changed })).not.toBe(revision);
  }
});
