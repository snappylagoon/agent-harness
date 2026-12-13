import { describe, expect, test } from "bun:test";

import { AgentError, isConfigDocumentKind } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { comparisonOf, documentSource, hunkLine, latestOf, refusalOf, restoreBlock, sessionSettingsSource, sideBySide, toggleSelection, typeSettingsSource, valueText } from "@agent-harness/app/features/history/History";
import type { HistoryRow } from "@agent-harness/app/features/history/History";

// The pure parts of the history UI (docs/APP.md, "Version history"): the selection, what it compares, why a restore is blocked, the hunk rows, and the three
// adapters over a stub client (which wire call each one makes).

const row = (version: number, extra: Partial<HistoryRow> = {}): HistoryRow => ({ version, source: "app", author: "me", createdAt: null, note: null, restoredFrom: null, redacted: false, purged: false, ...extra });

test.each([["agent", true], ["automation_script", false], [undefined, false]] as const)("configuration history kind %s is admitted: %s", (kind, admitted) => {
  expect(isConfigDocumentKind(kind)).toBe(admitted);
});

describe("toggleSelection: at most two", () => {
  test.each([
    ["adds the first", [], 3, [3]],
    ["adds the second", [3], 1, [3, 1]],
    ["a third pick drops the older pick", [3, 1], 2, [1, 2]],
    ["a picked one is unpicked", [3, 1], 3, [1]],
  ] as const)("%s", (_name, before, version, after) => {
    expect(toggleSelection(before, version)).toEqual([...after]);
  });
});

describe("comparisonOf", () => {
  test.each([
    ["nothing picked", [], null],
    ["one version is against the current one", [2], { from: 2, to: "latest" }],
    ["two versions are compared older first", [5, 2], { from: 2, to: 5 }],
  ] as const)("%s", (_name, selected, expected) => {
    expect(comparisonOf(selected)).toEqual(expected as never);
  });
});

describe("restoreBlock", () => {
  test.each([
    ["a plain old version can be restored", row(1), 3, undefined, null],
    ["the current version is blocked", row(3), 3, undefined, "This is already the current version"],
    ["a purged version is blocked", row(1, { purged: true }), 3, undefined, "The content of this version was purged"],
    ["a redacted version is blocked", row(1, { redacted: true }), 3, undefined, "This version holds a redacted value and cannot be restored"],
    ["the host's own reason wins", row(1, { redacted: true }), 3, "stdio servers cannot be restored", "stdio servers cannot be restored"],
  ] as const)("%s", (_name, one, latest, extra, expected) => {
    expect(restoreBlock(one, latest, extra)).toBe(expected);
  });

  test("latestOf is the highest version, 0 for none", () => {
    expect([latestOf([row(2), row(5), row(3)]), latestOf([])]).toEqual([5, 0]);
  });
});

describe("text helpers", () => {
  test.each([
    ["a string stays as it is", "a\nb", "a\nb"],
    ["a value is JSON", { a: 1 }, '{"a":1}'],
    ["nothing is empty", undefined, ""],
    ["a long text is cut", "x".repeat(500), `${"x".repeat(400)}...`],
  ] as const)("valueText: %s", (_name, value, expected) => {
    expect(valueText(value)).toBe(expected);
  });

  test.each([
    ["-gone", { mark: "removed", text: "gone" }],
    ["+new", { mark: "added", text: "new" }],
    [" kept", { mark: "same", text: "kept" }],
  ] as const)("hunkLine %s", (raw, expected) => {
    expect(hunkLine(raw)).toEqual(expected as never);
  });

  test("sideBySide pairs a run of removed and added lines and pads the shorter side", () => {
    const rows = sideBySide([" a", "-b", "-c", "+B", " d"]);
    expect(rows.map((one) => [one.left?.text ?? null, one.right?.text ?? null])).toEqual([["a", "a"], ["b", "B"], ["c", null], ["d", "d"]]);
  });

  test("refusalOf puts the code after the message", () => {
    expect(refusalOf(new AgentError({ code: "version_conflict", message: "v4 is newer", details: null }))).toBe("v4 is newer (version_conflict)");
    expect(refusalOf(new Error("down"))).toBe("down");
  });
});

describe("the adapters call the wire of their kind", () => {
  const calls: [string, unknown][] = [];
  const spy = (name: string, answer: unknown) => async (params: unknown) => {
    calls.push([name, params]);
    return answer;
  };
  const layer = { version: 2, createdAt: "2026-01-01T00:00:00Z", createdBy: "me" };
  const stub = {
    versions: { diff: spy("versions.diff", {}), restore: spy("versions.restore", { restoredFrom: 1, version: { version: 4 }, changed: true }) },
    sessions: { settings: { diff: spy("sessions.settings.diff", {}), restore: spy("sessions.settings.restore", { settings: { version: 3 }, changed: true }), versions: spy("sessions.settings.versions", { items: [layer] }) } },
    sessionTypes: { settings: { diff: spy("session_types.settings.diff", {}), restore: spy("session_types.settings.restore", { settings: { version: 3 }, changed: false }), versions: spy("session_types.settings.versions", { items: [layer] }) } },
  } as unknown as AgentClient;

  test("a document passes its kind, text refs and expectedVersion", async () => {
    const source = documentSource(stub, "mcp_server", "files");
    await source.diff(1, "latest");
    expect(await source.restore(1, 3, "back")).toEqual({ restoredFrom: 1, version: 4, changed: true });
    expect(calls.slice(-2)).toEqual([
      ["versions.diff", { kind: "mcp_server", key: "files", from: "1", to: "latest" }],
      ["versions.restore", { kind: "mcp_server", key: "files", version: "1", expectedVersion: 3, note: "back" }],
    ]);
  });

  test("a session's settings pass numbers, no `to` for the newest, and map a layer to a row", async () => {
    const source = sessionSettingsSource(stub, "s1");
    await source.diff(1, "latest");
    expect(calls.at(-1)).toEqual(["sessions.settings.diff", { sessionId: "s1", from: 1, to: undefined }]);
    expect(await source.list()).toEqual([row(2, { source: null, createdAt: layer.createdAt })]);
    expect(await source.restore(1, 2, undefined)).toEqual({ restoredFrom: 1, version: 3, changed: true });
    expect(calls.at(-1)).toEqual(["sessions.settings.restore", { sessionId: "s1", version: 1, expectedVersion: 2 }]);
  });

  test("a type's settings restore by code", async () => {
    const source = typeSettingsSource(stub, "chat");
    expect(await source.restore(1, 2, undefined)).toEqual({ restoredFrom: 1, version: 3, changed: false });
    expect(calls.at(-1)).toEqual(["session_types.settings.restore", { code: "chat", version: 1, expectedVersion: 2 }]);
  });
});
