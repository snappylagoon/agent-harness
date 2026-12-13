import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { DESKTOP_ID } from "../../../scripts/golden/DesktopCheck";
import { OFFLINE_ID, STATIC_COMMANDS, classifyGoldenFile, discoverGolden } from "../../../scripts/golden/Steps";
import { GOLDEN_TITLES, goldenLabel, goldenTitle, stepTitles, titlesTable } from "./Titles";

const root = resolve(import.meta.dir, "../../..");
const words = (text: string): number => text.trim().split(/\s+/).length;

/** Every id the gate knows: the manifests and comment ids of the golden files, the G00 steps and the desktop check. */
const scheduled = (): string[] => [
  ...discoverGolden(root).golden.flatMap((file) => classifyGoldenFile(file).ids),
  ...STATIC_COMMANDS.map((c) => c.id),
  `${OFFLINE_ID}-golden`,
  `${OFFLINE_ID}-full`,
  DESKTOP_ID,
];

describe("golden titles", () => {
  test("every scheduled id has an entry", () => {
    expect(scheduled().filter((id) => !(id in GOLDEN_TITLES))).toEqual([]);
  });

  test("no entry is unused", () => {
    const used = new Set(scheduled());
    expect(Object.keys(GOLDEN_TITLES).filter((id) => !used.has(id))).toEqual([]);
  });

  test.each(Object.entries(GOLDEN_TITLES))("%s keeps the style", (_id, t) => {
    expect(words(t.title)).toBeLessThanOrEqual(6);
    expect(words(t.description)).toBeLessThanOrEqual(14);
    expect(`${t.title}${t.description}`).not.toMatch(/[\r\n`]/);
  });

  test("docs/GOLDEN.md shows the table", () => {
    expect(readFileSync(resolve(root, "docs/GOLDEN.md"), "utf-8")).toContain(titlesTable());
  });

  test("goldenTitle throws for an unknown id, goldenLabel joins id and title", () => {
    expect(() => goldenTitle("G99")).toThrow("G99");
    expect(goldenLabel("G07")).toBe("G07 Skill and tool picking");
  });

  test.each([
    ["G07", undefined, ["Skill and tool picking"]],
    ["G30-Seams", ["G30"], ["MCP and skills seams"]],
    ["G03a", ["G03a", "G03b"], ["Memory extraction", "Memory recall"]],
    ["G30-Watcher", undefined, ["MCP and skills seams"]],
    ["nope", undefined, []],
  ] as [string, string[] | undefined, string[]][])("stepTitles(%s, %j)", (id, covers, expected) => {
    expect(stepTitles(id, covers).map((t) => t.title)).toEqual(expected);
  });
});
