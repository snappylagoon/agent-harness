import { describe, expect, test } from "bun:test";

import { commandRow, filterRows, groupByKind, groupByOrigin, mergedRows, reasonText, skillRow, stagedAttachmentRow, userPromptRow } from "@agent-harness/app/features/chat/PickerEntries";
import type { CommandItem, UserPromptItem } from "@agent-harness/app/features/chat/PickerEntries";
import { MentionScope } from "@agent-harness/app/features/chat/MentionSyntax";
import {
  CLOSED,
  ChoiceKind,
  PickerEventType,
  PickerKind,
  PickerSource,
  PickerTrigger,
  choiceOf,
  commandInDraft,
  detectTrigger,
  withoutToken,
  insertToken,
  isSkillShortcut,
  pickerKeyOf,
  pickerRowsOf,
  reducePicker,
  settleIndex,
} from "@agent-harness/app/features/chat/PickerState";
import type { Choice, Detected, Pickable, PickerEvent, PickerKey, PickerRows, PickerRowsSource, PickerState } from "@agent-harness/app/features/chat/PickerState";


const SCOPE_OF = {
  commands: MentionScope.All,
  skills: MentionScope.Skills,
  prompts: MentionScope.Prompts,
  mention: MentionScope.FilesAll,
} as const;
const open = (trigger: PickerTrigger, query: string, extra: Partial<Extract<PickerState, { kind: "open" }>> = {}): PickerState => ({
  kind: PickerKind.Open,
  trigger,
  source: PickerSource.Typed,
  anchor: 0,
  scope: SCOPE_OF[trigger],
  query,
  index: 0,
  ...extra,
});
const dismissed = (trigger: PickerTrigger, anchor = 0): PickerState => ({ kind: PickerKind.Dismissed, trigger, anchor });

describe("trigger detection", () => {
  test.each<[string, string, number, Omit<Detected, "end"> | null]>([
    ["a slash as the first character", "/", 1, { trigger: "commands", anchor: 0, scope: "all", query: "" }],
    ["the first word of a command", "/ren", 4, { trigger: "commands", anchor: 0, scope: "all", query: "ren" }],
    ["the caret inside the first word", "/rename x", 3, { trigger: "commands", anchor: 0, scope: "all", query: "re" }],
    ["arguments are being typed", "/rename ", 8, null],
    ["a slash after a word opens skills, prompts and commands", "a /b", 4, { trigger: "commands", anchor: 2, scope: "all", query: "b" }],
    ["a slash after a newline", "a\n/sk", 5, { trigger: "commands", anchor: 2, scope: "all", query: "sk" }],
    ["a slash in the middle of text, caret before the rest", "hello /sk world", 9, { trigger: "commands", anchor: 6, scope: "all", query: "sk" }],
    ["short skills prefix /s:", "x /s:pd", 7, { trigger: "commands", anchor: 2, scope: "skills", query: "pd" }],
    ["long skills prefix /skills:", "x /skills:pd", 12, { trigger: "commands", anchor: 2, scope: "skills", query: "pd" }],
    ["short prompts prefix /p:", "x /p:rev", 8, { trigger: "commands", anchor: 2, scope: "prompts", query: "rev" }],
    ["long prompts prefix /prompt:", "/prompt:rev", 11, { trigger: "commands", anchor: 0, scope: "prompts", query: "rev" }],
    ["short commands prefix /c:", "x /c:ren", 8, { trigger: "commands", anchor: 2, scope: "commands", query: "ren" }],
    ["long command prefix /cmd:", "x /cmd:pd", 9, { trigger: "commands", anchor: 2, scope: "commands", query: "pd" }],
    ["short unified files prefix /f:", "x /f:src", 8, { trigger: "commands", anchor: 2, scope: "files_all", query: "src" }],
    ["specific file prefix /file:", "/file:Host", 10, { trigger: "commands", anchor: 0, scope: "files", query: "Host" }],
    ["specific folder prefix /folder:", "/folder:src", 11, { trigger: "commands", anchor: 0, scope: "folders", query: "src" }],
    ["a ! alone at word start opens prompts", "!", 1, { trigger: "prompts", anchor: 0, scope: "prompts", query: "" }],
    ["a !prompt-name at word start", "use !rev", 8, { trigger: "prompts", anchor: 4, scope: "prompts", query: "rev" }],
    ["punctuation Hello! mid-word is ignored", "Hello!", 6, null],
    ["operator !== is ignored", "a !== b", 5, null],
    ["escaped !!review is ignored", "!!review", 8, null],
    ["a slash with an empty query in the middle", "x /", 3, { trigger: "commands", anchor: 2, scope: "all", query: "" }],
    ["a dollar in the middle", "asd $", 5, null],
    ["a dollar and a letter in the middle", "asd $a", 6, { trigger: "skills", anchor: 4, scope: "skills", query: "a" }],
    ["an at sign in the middle", "asd @", 5, { trigger: "mention", anchor: 4, scope: "files_all", query: "" }],
    ["a url", "see https://x/skills:a", 22, null],
    ["a path with a colon", "a/b:c", 5, null],
    ["a path in a word", "see src/a/b", 11, null],
    ["a skill token, caret inside it", "x $abcd", 4, { trigger: "skills", anchor: 2, scope: "skills", query: "a" }],
    ["two tokens: the caret is in the second", "$a and /b", 9, { trigger: "commands", anchor: 7, scope: "all", query: "b" }],
    ["two tokens: the caret is in the first", "$ab and /b", 3, { trigger: "skills", anchor: 0, scope: "skills", query: "ab" }],
    ["the caret after the space that ends a token", "a /b c", 5, null],
    ["unicode text before the token", "héllo wörld 日本 /sk", 18, { trigger: "commands", anchor: 15, scope: "all", query: "sk" }],
    ["a token right before an attachment pill", "look /sk [Image #1]", 8, { trigger: "commands", anchor: 5, scope: "all", query: "sk" }],
    ["a slash glued to an attachment pill", "[Image #1]/sk", 13, null],
    ["an amount", "$5", 2, null],
    ["an email", "a@b", 3, null],
    ["an at sign alone at the start", "@", 1, { trigger: "mention", anchor: 0, scope: "files_all", query: "" }],
    ["an at sign in a sentence", "look at @src/a", 14, { trigger: "mention", anchor: 8, scope: "files_all", query: "src/a" }],
    ["a file prefix", "@file:x", 7, { trigger: "mention", anchor: 0, scope: "files", query: "x" }],
    ["a folder prefix alone", "see @folder:", 12, { trigger: "mention", anchor: 4, scope: "folders", query: "" }],
    ["an unknown prefix is a plain query", "/foo:bar", 8, { trigger: "commands", anchor: 0, scope: "all", query: "foo:bar" }],
    ["an at word ended by a space", "@a ", 3, null],
    ["the caret inside an at word", "x @abc", 4, { trigger: "mention", anchor: 2, scope: "files_all", query: "a" }],
  ])("%s: %j at %p", (_what, draft, caret, expected) => {
    expect(detectTrigger(draft, caret)).toEqual(expected === null ? null : { ...expected, end: caret });
  });

  test.each<[string, string, readonly string[] | undefined, boolean]>([
    ["a slash in the middle with the names not loaded", "a /zz", undefined, true],
    ["a slash in the middle with an empty query", "a /", ["stop"], true],
    ["a slash in the middle that starts a known name", "a /st", ["stop"], true],
    ["a slash in the middle that starts a scope prefix (/p)", "a /p", ["stop"], true],
    ["a slash in the middle that is no known name", "a /tmp", ["stop"], false],
    ["a slash at the start is always open", "/tmp", ["stop"], true],
    ["a shell variable", "a $HOME", undefined, false],
    ["a positional shell variable", "a $1", undefined, false],
    ["a skill name", "a $deploy", undefined, true],
    ["a prompt name", "a !review", undefined, true],
  ])("%s: %s", (_what, draft, known, opens) => {
    expect(detectTrigger(draft, draft.length, known) !== null).toBe(opens);
  });

  test.each<[string, boolean]>([
    ["K", true],
    ["k", true],
    ["J", false],
  ])("Ctrl+Shift+%s is the skills shortcut: %p", (key, expected) => {
    const facts = { key, shiftKey: true, ctrlKey: true, metaKey: false, altKey: false, composing: false };
    expect(isSkillShortcut(facts)).toBe(expected);
  });
});

describe("the picker's transitions", () => {
  const sel = [true, false, true];

  test.each<[string, PickerState, PickerEvent, PickerState]>([
    ["closed: a slash opens the commands", CLOSED, { type: PickerEventType.TextChanged, draft: "/", caret: 1 }, open("commands", "")],
    ["closed: a $ and a letter opens the skills", CLOSED, { type: PickerEventType.TextChanged, draft: "x $a", caret: 4 }, open("skills", "a", { anchor: 2 })],
    ["closed: a ! and a letter opens the prompts", CLOSED, { type: PickerEventType.TextChanged, draft: "x !r", caret: 4 }, open("prompts", "r", { anchor: 2 })],
    ["closed: plain text stays closed", CLOSED, { type: PickerEventType.TextChanged, draft: "hi", caret: 2 }, CLOSED],
    ["closed: an amount stays closed", CLOSED, { type: PickerEventType.TextChanged, draft: "$5", caret: 2 }, CLOSED],
    ["closed: the shortcut opens the skills at the caret", CLOSED, { type: PickerEventType.ShortcutOpened, caret: 7 }, open("skills", "", { source: "shortcut", anchor: 7 })],
    ["open: typing narrows the query and resets the row", open("commands", "re", { index: 2 }), { type: PickerEventType.TextChanged, draft: "/ren", caret: 4 }, open("commands", "ren")],
    ["open: a space ends the token", open("commands", "rename"), { type: PickerEventType.TextChanged, draft: "/rename ", caret: 8 }, CLOSED],
    ["open: Escape on a typed token dismisses it", open("skills", "a", { anchor: 3 }), { type: PickerEventType.Escape }, dismissed("skills", 3)],
    ["closed: an at sign opens the mentions", CLOSED, { type: PickerEventType.TextChanged, draft: "see @a", caret: 6 }, open("mention", "a", { anchor: 4 })],
    ["closed: /p: opens prompts scope", CLOSED, { type: PickerEventType.TextChanged, draft: "/p:r", caret: 4 }, open("commands", "r", { scope: "prompts" })],
    ["closed: /f: opens files_all scope", CLOSED, { type: PickerEventType.TextChanged, draft: "/f:a", caret: 4 }, open("commands", "a", { scope: "files_all" })],
    ["open: a scope change resets the row and keeps the trigger", open("commands", "", { index: 2 }), { type: PickerEventType.TextChanged, draft: "/c:", caret: 3 }, open("commands", "", { scope: "commands" })],
  ])("%s", (_what, state, event, next) => {
    expect(reducePicker(state, event)).toEqual(next);
  });

  test.each([
    [0, [true, false, true], 0],
    [1, [true, false, true], 2],
    [2, [false, false, true], 2],
    [1, [false, false], -1],
    [0, [], -1],
  ])("the highlighted row from %p over %j is %p", (index, selectable, expected) => {
    expect(settleIndex(index, selectable)).toBe(expected);
  });
});

describe("keys", () => {
  const facts = (key: string, change: Partial<Parameters<typeof pickerKeyOf>[0]> = {}) => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, composing: false, ...change });
  test.each<[string, Parameters<typeof pickerKeyOf>[0], PickerRows, PickerKey]>([
    ["ArrowDown", facts("ArrowDown"), "none", "next"],
    ["ArrowUp", facts("ArrowUp"), "none", "previous"],
    ["Enter with a row picks", facts("Enter"), "row", "choose"],
    ["Enter while loading is held", facts("Enter"), "loading", "hold"],
    ["Enter with no row sends", facts("Enter"), "none", "pass"],
    ["Tab with a row", facts("Tab"), "row", "insert"],
    ["Escape", facts("Escape"), "none", "close"],
  ])("%s is %s", (_what, key, rows, expected) => {
    expect(pickerKeyOf(key, rows)).toBe(expected);
  });

  test.each<[string, boolean, PickerRowsSource, PickerRows]>([
    ["a row wins over loading", true, { from: "list", status: "loading" }, "row"],
    ["a loading list", false, { from: "list", status: "loading" }, "loading"],
    ["a search that waits or runs", false, { from: "search", view: "loading" }, "loading"],
    ["a search with no hit", false, { from: "search", view: "empty" }, "none"],
  ])("%s gives %s", (_what, hasRow, source, expected) => {
    expect(pickerRowsOf(hasRow, source)).toBe(expected);
  });
});

describe("what a choice does", () => {
  test.each<[string, PickerTrigger, Pickable, "choose" | "insert", boolean, Choice, boolean?]>([
    ["a skill is inserted as $name pill", "skills", { name: "pdf-report", requiredArguments: 0 }, "choose", true, { kind: ChoiceKind.Insert, token: "$pdf-report " }],
    ["a prompt from ! is inserted as !name pill", "prompts", { name: "review", requiredArguments: 0, kind: "prompt" }, "choose", true, { kind: ChoiceKind.Insert, token: "!review " }],
    ["a prompt from / is inserted as !name pill, never run", "commands", { name: "review", requiredArguments: 0, kind: "prompt" }, "choose", true, { kind: ChoiceKind.Insert, token: "!review " }],
    ["a staged attachment from /f: returns Attachment choice", "commands", { name: "notes.txt", requiredArguments: 0, kind: "attachment", attachment: { stagedIndex: 1 } }, "choose", true, { kind: ChoiceKind.Attachment, stagedIndex: 1 }],
    ["a command with arguments to give is inserted", "commands", { name: "rename", requiredArguments: 1 }, "choose", true, { kind: ChoiceKind.Insert, token: "/rename " }],
    ["a command with none runs on Enter", "commands", { name: "stop", requiredArguments: 0 }, "choose", true, { kind: ChoiceKind.Run, text: "/stop", inline: false }],
    ["a command with confirm runs on Enter to trigger confirmation dialog", "commands", { name: "delete", requiredArguments: 0, confirm: true }, "choose", true, { kind: ChoiceKind.Run, text: "/delete", inline: false }],
    ["wikilink mode inserts [name](skill:name), [name](prompt:name), [base](file:path) and [base/](folder:path)", "commands", { name: "review", requiredArguments: 0, kind: "prompt" }, "choose", true, { kind: ChoiceKind.Insert, token: "[review](prompt:review) " }, true],
    ["in the middle, a command with none runs on Enter and keeps the rest", "commands", { name: "stop", requiredArguments: 0 }, "choose", true, { kind: ChoiceKind.Run, text: "/stop", inline: true }, false],
    ["a file is inserted by its absolute path", "mention", { name: "p.ts", requiredArguments: 0, kind: "file", path: "/w/src/p.ts" }, "choose", true, { kind: ChoiceKind.Insert, token: "@/w/src/p.ts " }],
    ["a path with a space is quoted", "mention", { name: "c.ts", requiredArguments: 0, kind: "folder", path: "C:/a b/c.ts" }, "insert", true, { kind: ChoiceKind.Insert, token: '@"C:/a b/c.ts" ' }],
  ])("%s", (_what, trigger, row, how, canRun, expected, leading = true) => {
    const wikilinks = _what.startsWith("wikilink mode");
    expect(choiceOf(trigger, row, how, canRun, leading, wikilinks)).toEqual(expected);
  });

  test("insertToken, withoutToken and commandInDraft", () => {
    expect(insertToken("use !re now", 4, 7, "!review ")).toEqual({ text: "use !review now", caret: 11 });
    expect(withoutToken("asd /st more", 4, 7)).toEqual({ text: "asd more", caret: 4 });
    expect(commandInDraft("/ren Quarterly", "rename").text).toBe("/rename Quarterly");
  });
});

const item = (change: Partial<CommandItem>): CommandItem =>
  ({
    id: "x",
    name: "x",
    namespace: null,
    description: "",
    kind: "action",
    arguments: [],
    argumentHint: "",
    plugin: null,
    origin: "builtin",
    enabled: true,
    disabledReason: null,
    allowed: true,
    requires: "view",
    access: "read",
    confirm: false,
    standing: "active",
    clientAction: null,
    ...change,
  }) as CommandItem;

const promptItem = (change: Partial<UserPromptItem>): UserPromptItem =>
  ({
    id: "p",
    name: "review",
    namespace: null,
    description: "Review changes",
    arguments: [],
    argumentHint: "[focus]",
    plugin: "user-prompts-examples",
    origin: "shipped",
    canEdit: false,
    enabled: true,
    disabledReason: null,
    override: false,
    standing: "active",
    ...change,
  }) as UserPromptItem;

describe("rows and grouping order", () => {
  test("unfiltered / orders groups strictly as Skills -> Prompts -> Commands", () => {
    const s = skillRow({ name: "alpha", description: "d", loading: "on_demand", plugin: null, origin: "user", editable: false, referenceCount: 0, brokenCount: 0, inputs: [], scope: null, linkedTools: [] });
    const p = userPromptRow(promptItem({ name: "review" }));
    const c = commandRow(item({ name: "rename" }));
    const merged = mergedRows([s], [p], [c]);
    expect(groupByKind(merged).map((group) => group.label)).toEqual(["Skills", "Prompts", "Commands"]);
  });

  test("/f: and @ order groups strictly as Attachments -> Files -> Folders", () => {
    const a = stagedAttachmentRow({ name: "notes.txt", type: "text/plain" }, 0);
    const groups = groupByKind([
      { ...a, id: "folder:/w/src", kind: "folder", name: "src" },
      { ...a, id: "file:/w/a.ts", kind: "file", name: "a.ts" },
      a,
    ]);
    expect(groups.map((group) => group.label)).toEqual(["Attachments", "Files", "Folders"]);
  });

  test.each<[string, Partial<CommandItem>, boolean, string | null]>([
    ["a plain command", {}, true, null],
    ["colliding", { standing: "colliding", enabled: false, disabledReason: "colliding" }, false, reasonText("colliding")],
    ["not allowed", { allowed: false }, false, "You are not allowed to run it here"],
    ["off with no reason given", { enabled: false }, false, "Turned off"],
  ])("%s: selectable %p", (_what, change, selectable, reason) => {
    const row = commandRow(item(change));
    expect([row.selectable, row.reason]).toEqual([selectable, reason]);
  });

  test("prompt rows support origin grouping and workspace_off disabled reason", () => {
    const off = userPromptRow(promptItem({ origin: "workspace", enabled: false, disabledReason: "workspace_off" }));
    expect([off.selectable, off.reason]).toEqual([false, reasonText("workspace_off")]);
    const grouped = groupByOrigin([
      userPromptRow(promptItem({ name: "a", origin: "workspace" })),
      userPromptRow(promptItem({ name: "b", origin: "shipped" })),
      userPromptRow(promptItem({ name: "c", origin: "user" })),
    ]);
    expect(grouped.map((group) => group.origin)).toEqual(["shipped", "user", "workspace"]);
  });

  test("filterRows ranks prefix before substring before description", () => {
    const rows = [item({ name: "archive", description: "Close it" }), item({ name: "git:status", namespace: "git", description: "Say what changed" }), item({ name: "rename", description: "Give a new title to the archive" })].map(commandRow);
    expect(filterRows(rows, "ARCH").map((row) => row.name)).toEqual(["archive", "rename"]);
  });
});
