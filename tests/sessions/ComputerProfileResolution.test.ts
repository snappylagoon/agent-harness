import { expect, test } from "bun:test";

import { computerProfileName, resolveComputerRestriction } from "@agent-harness/sessions/ComputerProfileResolution";
import { newComputerProfile } from "@agent-harness/sessions/records/index";

const PROFILES = [newComputerProfile({ id: "editors", name: "Editors", mode: "allow_list", patterns: ["process:notepad.exe"] })];
const lookup = (name: string) => PROFILES.find((profile) => profile.name === name) ?? null;

test.each([
  ["an agent layer with a profile", { agent: { computer: { profile: "Editors" } } }, [{ name: "Editors" }]],
  ["an agent layer without one", { agent: {} }, []],
  ["no layer", null, []],
])("the name of %s", (_name, layer, names) => {
  expect(computerProfileName(layer)).toEqual(names);
});

test("a found name gives the restriction and a revision", () => {
  const { restriction, statuses } = resolveComputerRestriction([{ name: "Editors" }], lookup);
  expect(restriction?.profiles).toMatchObject([{ id: "editors", name: "Editors", mode: "allow_list", patterns: ["process:notepad.exe"] }]);
  expect(statuses).toMatchObject([{ name: "Editors", status: "found", revision: restriction?.profiles[0]?.revision }]);
});

test("a missing name gives no restriction and a missing status", () => {
  const { restriction, statuses } = resolveComputerRestriction([{ name: "Ghost" }], lookup);
  expect(restriction).toBeUndefined();
  expect(statuses).toMatchObject([{ name: "Ghost", status: "missing" }]);
});

test("the same profile named twice counts once", () => {
  expect(resolveComputerRestriction([{ name: "Editors" }, { name: "Editors" }], lookup).restriction?.profiles).toHaveLength(1);
});
