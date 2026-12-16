import { describe, expect, test } from "bun:test";

import { filterProfiles, modeLabel, patternCountLabel, rowLabel, sortProfiles } from "@agent-harness/app/features/settings/BrowserProfiles";

const rows = [
  { id: "b", name: "banking", description: "Never these", mode: "deny_list" as const, patterns: ["bank.com", "*.pay.io"] },
  { id: "a", name: "Docs only", description: "", mode: "allow_list" as const, patterns: ["docs.example.com"] },
  { id: "c", name: "empty", description: "", mode: "deny_list" as const, patterns: [] },
];

describe("the profile list helpers", () => {
  test.each([
    ["no search keeps all", "", ["b", "a", "c"]],
    ["by name, any case", "DOCS", ["a"]],
    ["by description", "never", ["b"]],
    ["by pattern", "pay.io", ["b"]],
    ["nothing matches", "zzz", []],
  ])("search: %s", (_what, search, ids) => {
    expect(filterProfiles(rows, search).map((row) => row.id)).toEqual(ids);
  });

  test("sorted by name, ignoring case", () => {
    expect(sortProfiles(rows).map((row) => row.id)).toEqual(["b", "a", "c"].sort((x, y) => rows.find((r) => r.id === x)!.name.toLowerCase().localeCompare(rows.find((r) => r.id === y)!.name.toLowerCase())));
  });

  test.each([
    [rows[0]!, "Deny list, 2 patterns"],
    [rows[1]!, "Allow list, 1 pattern"],
    [rows[2]!, "Deny list, no patterns"],
  ])("row label %#", (row, label) => {
    expect(rowLabel(row)).toBe(label);
  });

  test("the parts of the label", () => {
    expect(modeLabel("allow_list")).toBe("Allow list");
    expect(patternCountLabel({ patterns: Array.from({ length: 12 }, () => "a.com") })).toBe("12 patterns");
  });
});
