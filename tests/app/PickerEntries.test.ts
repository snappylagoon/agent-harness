import { describe, expect, test } from "bun:test";

import { MentionScope } from "@agent-harness/app/features/chat/MentionSyntax";
import { fileRow, groupByKind, mergedRows, rowsForScope, showGroups } from "@agent-harness/app/features/chat/PickerEntries";
import type { FileHit, PickerRow } from "@agent-harness/app/features/chat/PickerEntries";

const row = (kind: PickerRow["kind"], name: string): PickerRow => ({ id: `${kind}:${name}`, kind, name, namespace: null, description: "", hint: "", badge: "", origin: "", confirm: false, path: "", requiredArguments: 0, selectable: true, reason: null });
const hit = (kind: FileHit["kind"], path: string): FileHit => ({ name: path.split("/").pop() ?? path, path, dir: path.slice(0, path.lastIndexOf("/")), kind, root: "/w" });

const commands = [row("command", "a"), row("command", "b")];
const skills = [row("skill", "s")];
const files = [fileRow(hit("file", "/w/x.ts")), fileRow(hit("folder", "/w/src"))];

describe("file rows", () => {
  test.each<[FileHit, string, PickerRow["kind"]]>([
    [hit("file", "/w/src/x.ts"), "file:/w/src/x.ts", "file"],
    [hit("folder", "/w/src"), "folder:/w/src", "folder"],
  ])("%j", (found, id, kind) => {
    expect(fileRow(found)).toMatchObject({ id, kind, name: found.name, description: found.dir, path: found.path, selectable: true, reason: null });
  });
});

describe("what a scope lists", () => {
  test.each<[MentionScope, string[]]>([
    [MentionScope.All, ["command:a", "command:b", "skill:s", "file:/w/x.ts", "folder:/w/src"]],
    [MentionScope.Commands, ["command:a", "command:b"]],
    [MentionScope.Skills, ["skill:s"]],
    [MentionScope.Files, ["file:/w/x.ts"]],
    [MentionScope.Folders, ["folder:/w/src"]],
  ])("%s", (scope, ids) => {
    expect(rowsForScope(scope, { commands, skills, files }).map((entry) => entry.id)).toEqual(ids);
  });

  test("the slash list is the commands, then the skills", () => {
    expect(mergedRows(commands, skills).map((entry) => entry.id)).toEqual(["command:a", "command:b", "skill:s"]);
  });
});

describe("groups", () => {
  test("in a fixed order with their labels, empty ones dropped", () => {
    expect(groupByKind([...files, ...skills]).map((group) => [group.label, group.rows.length])).toEqual([["Skills", 1], ["Files", 1], ["Folders", 1]]);
  });

  test.each<[string, PickerRow[], boolean]>([
    ["none", [], false],
    ["one kind", commands, false],
    ["two kinds", [...commands, ...skills], true],
  ])("headings with %s: %p", (_what, rows, shown) => {
    expect(showGroups(rows)).toBe(shown);
  });
});
