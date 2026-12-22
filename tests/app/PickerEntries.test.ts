import { describe, expect, test } from "bun:test";

import { MentionScope } from "@agent-harness/app/features/chat/MentionSyntax";
import { fileRow, groupByKind, mergedRows, rowsForScope } from "@agent-harness/app/features/chat/PickerEntries";
import type { FileHit, PickerRow } from "@agent-harness/app/features/chat/PickerEntries";

const row = (kind: PickerRow["kind"], name: string): PickerRow => ({ id: `${kind}:${name}`, kind, name, namespace: null, description: "", hint: "", badge: "", origin: "", confirm: false, path: "", requiredArguments: 0, selectable: true, reason: null });
const hit = (kind: FileHit["kind"], path: string): FileHit => ({ name: path.split("/").pop() ?? path, path, dir: path.slice(0, path.lastIndexOf("/")), kind, root: "/w" });

const commands = [row("command", "a"), row("command", "b")];
const prompts = [row("prompt", "p")];
const skills = [row("skill", "s")];
const attachments = [row("attachment", "att.pdf")];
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
    [MentionScope.All, ["skill:s", "prompt:p", "command:a", "command:b", "attachment:att.pdf", "file:/w/x.ts", "folder:/w/src"]],
    [MentionScope.Commands, ["command:a", "command:b"]],
    [MentionScope.Prompts, ["prompt:p"]],
    [MentionScope.Skills, ["skill:s"]],
    [MentionScope.FilesAll, ["attachment:att.pdf", "file:/w/x.ts", "folder:/w/src"]],
    [MentionScope.Files, ["attachment:att.pdf", "file:/w/x.ts"]],
    [MentionScope.Folders, ["folder:/w/src"]],
  ])("%s", (scope, ids) => {
    expect(rowsForScope(scope, { commands, prompts, skills, attachments, files }).map((entry) => entry.id)).toEqual(ids);
  });

  test("the slash list is Skills, then Prompts, then Commands", () => {
    expect(mergedRows(skills, prompts, commands).map((entry) => entry.id)).toEqual(["skill:s", "prompt:p", "command:a", "command:b"]);
  });
});

describe("groups", () => {
  test("in a fixed order with their labels, empty ones dropped", () => {
    expect(groupByKind([...files, ...commands, ...prompts, ...skills, ...attachments]).map((group) => [group.label, group.rows.length])).toEqual([
      ["Skills", 1],
      ["Prompts", 1],
      ["Commands", 2],
      ["Attachments", 1],
      ["Files", 1],
      ["Folders", 1],
    ]);
  });

  test("one kind is one group with its label", () => {
    expect(groupByKind(skills).map((group) => group.label)).toEqual(["Skills"]);
  });
});
