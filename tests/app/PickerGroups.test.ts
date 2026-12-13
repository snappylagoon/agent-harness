import { describe, expect, test } from "bun:test";

import { pickerGroups } from "@agent-harness/app/features/sessions/PickerGroups";

const lead = { id: "lead", title: "Lead" };
const a = { id: "a", title: "A" };
const b = { id: "b", title: null };

describe("pickerGroups", () => {
  test.each([
    ["a root with children lists them, no Parent", { currentId: "lead", parent: null, children: [a, b] }, { parent: null, subAgents: [a, b] }],
    ["a child lists its parent and its siblings", { currentId: "a", parent: lead, children: [a, b] }, { parent: lead, subAgents: [a, b] }],
    ["a child whose parent is gone has no Parent item", { currentId: "a", parent: null, children: [] }, { parent: null, subAgents: [] }],
    ["a root with none has nothing", { currentId: "lead", parent: null, children: [] }, { parent: null, subAgents: [] }],
  ])("%s", (_name, input, expected) => {
    expect(pickerGroups(input)).toEqual(expected);
  });
});
