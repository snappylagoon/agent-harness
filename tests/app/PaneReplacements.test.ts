import { describe, expect, test } from "bun:test";

import { paneReplacementsOf } from "@agent-harness/app/slots/Entries";
import { isReplaceablePane, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { UI_REPLACEABLE_PANES } from "@agent-harness/protocol/wire/Ui";

// Which plugin pane draws a replaced built-in kind: the first entry in the registry's order wins, the others are ignored.

const entry = (id: string, replaces: string | undefined, source: "plugin" | "builtin" = "plugin") => ({ slot: "app.pane", id, order: 1, source, replaces, render: () => null }) as never;

describe("pane replacements", () => {
  test("the kinds the app may replace are the contract's, and never the plugin kind", () => {
    expect(Object.values(PaneKind).filter(isReplaceablePane).sort()).toEqual([...UI_REPLACEABLE_PANES].sort());
    expect(isReplaceablePane(PaneKind.Plugin)).toBe(false);
  });

  test.each([
    ["no entry replaces", [entry("ui-plugins/a.notes", undefined)], {}, []],
    ["one entry replaces browser", [entry("ui-plugins/a.b", "browser")], { browser: "ui-plugins/a.b" }, []],
    ["two replace browser: the first wins, the second is ignored", [entry("ui-plugins/a.b", "browser"), entry("ui-plugins/z.b", "browser")], { browser: "ui-plugins/a.b" }, ["ui-plugins/z.b"]],
    ["two kinds are independent", [entry("ui-plugins/a.b", "browser"), entry("ui-plugins/z.t", "terminal")], { browser: "ui-plugins/a.b", terminal: "ui-plugins/z.t" }, []],
    ["a kind that cannot be replaced is not honoured", [entry("ui-plugins/a.p", "plugin")], {}, []],
    ["a built-in entry is never a replacement", [entry("app/b", "browser", "builtin")], {}, []],
  ] as const)("%s", (_name, entries, winners, ignored) => {
    const result = paneReplacementsOf(entries as never);
    expect(Object.fromEntries([...result.winners].map(([kind, one]) => [kind, one.id]))).toEqual(winners as never);
    expect(result.ignored.map((one) => one.entry.id)).toEqual(ignored as never);
  });
});
