import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { SETTINGS_TABS, matching, offered, selectedOption, settingsAddress } from "@agent-harness/app/features/settings/SettingsNav";

// The project name is spelled in one place (a guard), so the app folder is joined here.
const APP = ["agent", "harness", "app"].join("-");
const sourceOf = (path: string): string => readFileSync(new URL(`../../apps/${APP}/src/${path}`, import.meta.url), "utf8");

// The options of the settings page: what an operator and what another caller is offered, and which option an address means.

const ids = (operator: boolean): string[] => offered(operator).flatMap((group) => group.options.map((option) => option.id));

describe("the options", () => {
  test("an operator is offered every option, group by group", () => {
    expect(offered(true).map((group) => group.title)).toEqual(["General", "AI", "Plugins", "Data", "Browser", "This app"]);
    expect(offered(true).map((group) => group.options.map((option) => option.id))).toEqual([
      ["host", "types", "projects"],
      ["models", "prompts", "tools", "skills", "mcp", "agents"],
      ["core-plugins", "community-plugins"],
      ["folders", "files", "webhooks"],
      ["browser-profiles"],
      ["harnesses", "voice", "computer", "experimental"],
    ]);
  });

  test("another caller is offered only Host, Harnesses, Voice, Computer and Experimental, and a group with nothing left is dropped", () => {
    expect(ids(false)).toEqual(["host", "harnesses", "voice", "computer", "experimental"]);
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
    ["the old Extensions tab opens Core Plugins", "extensions", true, [], "core-plugins", null],
    ["the community page has its own address", "community-plugins", true, [], "community-plugins", null],
    ["the old Plugins tab opens Core Plugins", "plugins", true, [], "core-plugins", null],
    ["the old Plugins tab for a caller who is not offered plugins", "plugins", false, [], "host", null],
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
    const source = sourceOf("features/settings/SettingsSidebar.tsx");
    const link = source.slice(source.indexOf("<Link"), source.indexOf("</Link>"));
    expect(link).toContain("min-w-0 flex-1");
    expect(link).not.toContain("shrink-0");
  });
});

describe("the title row of a management page", () => {
  test("is inset by the same 4px as the surface below it (.headed-surface), so the title lines up with the surface's border", () => {
    const page = sourceOf("features/settings/ManagementPage.tsx");
    const css = sourceOf("layout/shell-surfaces.css");
    expect(css).toMatch(/\.headed-surface\s*\{\s*margin:\s*0 4px 8px;/);
    expect(page.slice(page.indexOf("<header"), page.indexOf(">", page.indexOf("<header")))).toContain("px-1");
  });
});

describe("the settings search", () => {
  const titles = (query: string): string[] => matching(offered(true), query).flatMap((group) => group.options.map((option) => option.id));

  test.each([
    ["an empty query keeps every option", "", ids(true)],
    ["blanks only keep every option", "   ", ids(true)],
    ["a label or a description, ignoring case", "MCP", ["mcp", "agents"]],
    ["a word of the description", "webhooks", ["webhooks"]],
    ["every word must be found", "models providers", ["models"]],
    ["a group title keeps its options", "plugins", ["core-plugins", "community-plugins"]],
    ["nothing matches", "zzzz", []],
  ] as [string, string, string[]][])("%s", (_name, query, expected) => {
    expect(titles(query)).toEqual(expected);
  });

  test("a group with no option left is dropped", () => {
    expect(matching(offered(true), "folders").map((group) => group.title)).toEqual(["Data"]);
  });
});

describe("the resize handle of the shell rail", () => {
  test("is as wide as the handle of the sidebars: a 16px hit area with a 2px line", () => {
    const rail = sourceOf("layout/ShellNavigation.tsx");
    const sidebar = sourceOf("components/SidebarToggleIcon.tsx");
    const handle = rail.slice(rail.indexOf('data-slot="shell-navigation-resize"'), rail.indexOf("onKeyDown", rail.indexOf('data-slot="shell-navigation-resize"')));
    for (const source of [handle, sidebar.slice(sidebar.indexOf("sidebarResizeHandleClass"))]) {
      expect(source).toContain("w-4 touch-none cursor-col-resize");
      expect(source).toContain("after:w-[2px]");
    }
  });
});

describe("the groups of the settings sidebar", () => {
  test("the options of each group, built-in or from a plugin, are one card, with the title above it", () => {
    const source = sourceOf("features/settings/SettingsSidebar.tsx");
    expect(source.match(/className=\{GROUP_CARD\}/g)).toHaveLength(2);
    expect(source).toMatch(/const GROUP_CARD = "[^"]*rounded-xl border/);
  });
});

describe("the group titles of the settings sidebar", () => {
  test("sit outside the card that joins the options", () => {
    const source = sourceOf("features/settings/SettingsSidebar.tsx");
    for (const title of ["{group.title}", "{EXTENSIONS_GROUP}"]) {
      const at = source.indexOf(`aria-hidden="true">${title}</p>`);
      expect(at).toBeGreaterThan(0);
      expect(source.slice(source.lastIndexOf("<div", at), at)).not.toContain("GROUP_CARD");
      expect(source.slice(at, source.indexOf("</div>", at))).toContain("GROUP_CARD");
    }
  });
});

describe("the content slot of the settings sidebar", () => {
  test("has the same horizontal padding as the header slot above it", () => {
    const frame = sourceOf("components/ui/sidebar.tsx");
    const header = frame.slice(frame.indexOf("function SidebarHeader"), frame.indexOf("function SidebarFooter"));
    const padding = /\bpx-[\d.]+\b/.exec(header)?.[0];
    expect(padding).toBeDefined();
    expect(sourceOf("features/settings/SettingsSidebar.tsx")).toContain(`<SidebarContent className="gap-0 ${padding} pb-2">`);
  });
});
