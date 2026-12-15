import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { SETTINGS_TABS, offered, selectedOption, settingsAddress } from "@agent-harness/app/features/settings/SettingsNav";

// The options of the settings page: what an operator and what another caller is offered, and which option an address means.

const ids = (operator: boolean): string[] => offered(operator).flatMap((group) => group.options.map((option) => option.id));

describe("the options", () => {
  test("an operator is offered every option, group by group", () => {
    expect(offered(true).map((group) => group.title)).toEqual(["General", "Capabilities", "Extensibility", "Data", "This app"]);
    expect(offered(true).map((group) => group.options.map((option) => option.id))).toEqual([
      ["host", "types", "models"],
      ["prompts", "tools", "mcp", "skills", "agents", "projects"],
      ["plugins", "extensions"],
      ["folders", "files", "webhooks"],
      ["experimental"],
    ]);
  });

  test("another caller is offered only Host and Experimental, and a group with nothing left is dropped", () => {
    expect(ids(false)).toEqual(["host", "experimental"]);
    expect(offered(false).map((group) => group.title)).toEqual(["General", "This app"]);
  });

  test("every option has a label, a line of what it is for and a group", () => {
    for (const option of SETTINGS_TABS) {
      expect(option.label).not.toBe("");
      expect(option.about.endsWith(".")).toBe(true);
      expect(option.group).not.toBe("");
    }
  });

  test("the ids are unique", () => {
    expect(new Set(SETTINGS_TABS.map((option) => option.id)).size).toBe(SETTINGS_TABS.length);
  });

  test("a table with fewer tabs offers fewer, and the groups follow the table", () => {
    const some = SETTINGS_TABS.filter((option) => option.id === "host" || option.id === "folders");
    expect(offered(true, some).map((group) => group.title)).toEqual(["General", "Data"]);
    expect(offered(false, some).map((group) => group.title)).toEqual(["General"]);
  });
});

describe("the option an address means", () => {
  test.each([
    ["no tab", null, true, [], "host", null],
    ["a known tab", "folders", true, [], "folders", null],
    ["a tab that is now a section of Host (doctor)", "doctor", true, [], "host", null],
    ["a tab that is now a section of Host (explain)", "explain", false, [], "host", null],
    ["an operator tab for another caller", "folders", false, [], "host", null],
    ["a tab nobody knows", "nothing", true, [], "host", null],
    ["a tab the registry does not hold (only Host and Folders are in the table)", "models", true, [], "host", ["host", "folders"]],
    ["a plugin's tab that is there", "acme/panel", true, ["acme/panel"], "acme/panel", null],
    ["a plugin's tab that is gone", "acme/panel", true, [], "host", null],
  ] as [string, string | null, boolean, string[], string, string[] | null][])("%s", (_what, tab, operator, plugged, expected, only) => {
    const tabs = only === null ? SETTINGS_TABS : SETTINGS_TABS.filter((option) => only.includes(option.id));
    expect(selectedOption(tab, operator, plugged, tabs)).toBe(expected);
  });

  test("an option's address", () => {
    expect(settingsAddress("folders")).toBe("/settings?tab=folders");
    expect(settingsAddress("acme/panel")).toBe("/settings?tab=acme%2Fpanel");
  });
});

describe("the Back link of the settings sidebar", () => {
  test("fills the width of its row instead of the width of its text", () => {
    const source = readFileSync(new URL("../../apps/agent-harness-app/src/features/settings/SettingsSidebar.tsx", import.meta.url), "utf8");
    const link = source.slice(source.indexOf("<Link"), source.indexOf("</Link>"));
    expect(link).toContain("min-w-0 flex-1");
    expect(link).not.toContain("shrink-0");
  });
});

describe("the title row of a management page", () => {
  test("is inset by the same 4px as the surface below it (.headed-surface), so the title lines up with the surface's border", () => {
    const page = readFileSync(new URL("../../apps/agent-harness-app/src/features/settings/ManagementPage.tsx", import.meta.url), "utf8");
    const css = readFileSync(new URL("../../apps/agent-harness-app/src/layout/shell-surfaces.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.headed-surface\s*\{\s*margin:\s*0 4px 8px;/);
    expect(page.slice(page.indexOf("<header"), page.indexOf(">", page.indexOf("<header")))).toContain("px-1");
  });
});
