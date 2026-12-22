import { describe, expect, test } from "bun:test";

import { BrowserAccessProfileMode } from "../../packages/core/src/BrowserProfiles";
import { browserProfileItem, PICKER_KINDS } from "@agent-harness/app/features/pickers/Kinds";
import { definitionOf, formOf } from "@agent-harness/app/features/settings/Agents";
import type { Definition } from "@agent-harness/app/features/settings/Agents";
import { missingProfileName } from "@agent-harness/app/features/settings/BrowserProfileRefs";
import type { ProfileRow } from "@agent-harness/app/features/settings/BrowserProfiles";

const profile: ProfileRow = { id: "p1", name: "News", description: "Reading sites", mode: BrowserAccessProfileMode.AllowList, patterns: ["example.com", "*.news.org"] };

describe("the browser profile picker row", () => {
  test("is its own kind", () => {
    expect(PICKER_KINDS).toContain("browser_profiles");
  });

  test("the name is the id (the association is by name), the mode is the badge, the patterns are searchable", () => {
    expect(browserProfileItem(profile)).toEqual({ id: "News", label: "News", description: "Reading sites", badge: "Allow list", searchText: "News Reading sites example.com *.news.org" });
    expect(browserProfileItem({ ...profile, mode: BrowserAccessProfileMode.DenyList, description: "" })).toMatchObject({ badge: "Deny list", searchText: "News example.com *.news.org" });
  });
});

describe("a profile name the list lacks", () => {
  const rows = [{ name: "News" }, { name: "Work" }];
  const cases: [string, readonly { name: string }[] | undefined, string | null][] = [
    ["News", rows, null],
    ["Gone", rows, "Gone"],
    [" Gone ", rows, "Gone"],
    ["", rows, null],
    ["Gone", undefined, null],
    ["Gone", [], "Gone"],
  ];
  test.each(cases)("%p in %j", (name, list, expected) => {
    expect(missingProfileName(name, list)).toBe(expected);
  });
});

describe("the agent form keeps the browser profile", () => {
  const base: Definition = { version: 1, agent: "a", description: "d", instructions: "i", browser_profile: "News", future_key: { x: 1 } };

  test("it reads and writes browser_profile, trimmed, and a round trip is stable", () => {
    expect(formOf(base).browserProfile).toBe("News");
    expect(definitionOf({ ...formOf(base), browserProfile: " Work " }, base)["browser_profile"]).toBe("Work");
    expect(definitionOf(formOf(base), base)["browser_profile"]).toBe("News");
  });

  test("an empty profile leaves the key out", () => {
    expect("browser_profile" in definitionOf({ ...formOf(base), browserProfile: "" }, base)).toBe(false);
    expect(formOf({ version: 1, agent: "a" }).browserProfile).toBe("");
  });
});

describe("the reasoning level of an agent", () => {
  const base = { version: 1, agent: "a", description: "d", instructions: "i", reasoning: "high" };
  test.each([
    ["is read into the form", formOf(base).reasoning, "high"],
    ["is kept when the form is unchanged", definitionOf(formOf(base), base)["reasoning"], "high"],
    ["is changed by the form", definitionOf({ ...formOf(base), reasoning: "low" }, base)["reasoning"], "low"],
    ["is removed when the form is empty", "reasoning" in definitionOf({ ...formOf(base), reasoning: "" }, base), false],
  ])("%s", (_what, actual, expected) => {
    expect(actual).toBe(expected);
  });
});
