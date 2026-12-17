import { describe, expect, test } from "bun:test";

import { commandRow, filterRows, groupByOrigin, reasonText, skillRow } from "@agent-harness/app/features/chat/PickerEntries";
import type { CommandItem } from "@agent-harness/app/features/chat/PickerEntries";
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
import type { Choice, Pickable, PickerEvent, PickerKey, PickerRows, PickerRowsSource, PickerState } from "@agent-harness/app/features/chat/PickerState";

// The picker's state machine and what feeds it (docs/specs/CHAT_COMPOSER_PLAN.md, 4.3): trigger detection, the transition table, the key a picker
// takes, what a choice does, the rows and their search.

const SCOPE_OF = { commands: MentionScope.All, skills: MentionScope.Skills, mention: MentionScope.All } as const;
const open = (trigger: PickerTrigger, query: string, extra: Partial<Extract<PickerState, { kind: "open" }>> = {}): PickerState => ({ kind: PickerKind.Open, trigger, source: PickerSource.Typed, anchor: 0, scope: SCOPE_OF[trigger], query, index: 0, ...extra });
const dismissed = (trigger: PickerTrigger, anchor = 0): PickerState => ({ kind: PickerKind.Dismissed, trigger, anchor });

describe("trigger detection", () => {
  test.each<[string, string, number, ReturnType<typeof detectTrigger>]>([
    ["a slash as the first character", "/", 1, { trigger: "commands", anchor: 0, scope: "all", query: "" }],
    ["the first word of a command", "/ren", 4, { trigger: "commands", anchor: 0, scope: "all", query: "ren" }],
    ["the caret inside the first word", "/rename x", 3, { trigger: "commands", anchor: 0, scope: "all", query: "re" }],
    ["arguments are being typed", "/rename ", 8, null],
    ["a slash after a word opens the commands and skills", "a /b", 4, { trigger: "commands", anchor: 2, scope: "all", query: "b" }],
    ["a slash after a newline", "a\n/sk", 5, { trigger: "commands", anchor: 2, scope: "all", query: "sk" }],
    ["a slash in the middle of text, caret before the rest", "hello /sk world", 9, { trigger: "commands", anchor: 6, scope: "all", query: "sk" }],
    ["the skills prefix in the middle", "x /skills:pd", 12, { trigger: "commands", anchor: 2, scope: "skills", query: "pd" }],
    ["a command prefix in the middle", "x /cmd:pd", 9, { trigger: "commands", anchor: 2, scope: "commands", query: "pd" }],
    ["a slash with an empty query in the middle", "x /", 3, { trigger: "commands", anchor: 2, scope: "all", query: "" }],
    ["a slash at the end of text typed by a person", "asd /", 5, { trigger: "commands", anchor: 4, scope: "all", query: "" }],
    ["a slash, then more text after the caret", "asd / more", 5, { trigger: "commands", anchor: 4, scope: "all", query: "" }],
    ["a dollar in the middle", "asd $", 5, null],
    ["a dollar and a letter in the middle", "asd $a", 6, { trigger: "skills", anchor: 4, scope: "skills", query: "a" }],
    ["an at sign in the middle", "asd @", 5, { trigger: "mention", anchor: 4, scope: "all", query: "" }],
    ["a url", "see https://x/skills:a", 22, null],
    ["a path with a colon", "a/b:c", 5, null],
    ["a path in a word", "see src/a/b", 11, null],
    ["a skill token, caret inside it", "x $abcd", 4, { trigger: "skills", anchor: 2, scope: "skills", query: "a" }],
    ["two tokens: the caret is in the second", "$a and /b", 9, { trigger: "commands", anchor: 7, scope: "all", query: "b" }],
    ["two tokens: the caret is in the first", "$ab and /b", 3, { trigger: "skills", anchor: 0, scope: "skills", query: "ab" }],
    ["two slash tokens: the caret is in the second", "/a and /b", 9, { trigger: "commands", anchor: 7, scope: "all", query: "b" }],
    ["the caret after the space that ends a token", "a /b c", 5, null],
    ["unicode text before the token", "héllo wörld 日本 /sk", 18, { trigger: "commands", anchor: 15, scope: "all", query: "sk" }],
    ["a token right before an attachment pill", "look /sk [Image #1]", 8, { trigger: "commands", anchor: 5, scope: "all", query: "sk" }],
    ["a slash glued to an attachment pill", "[Image #1]/sk", 13, null],
    ["a dollar and a letter", "$s", 2, { trigger: "skills", anchor: 0, scope: "skills", query: "s" }],
    ["a skill after words", "use $pdf-re", 11, { trigger: "skills", anchor: 4, scope: "skills", query: "pdf-re" }],
    ["a skill on a new line", "a\n$re", 5, { trigger: "skills", anchor: 2, scope: "skills", query: "re" }],
    ["a skill in a command's arguments", "/review $ho", 11, { trigger: "skills", anchor: 8, scope: "skills", query: "ho" }],
    ["an amount", "$5", 2, null],
    ["an amount in a sentence", "it costs $5.50", 14, null],
    ["a dollar alone", "$", 1, null],
    ["a dollar inside a word", "a$b", 3, null],
    ["a word after a skill is typed", "$pdf ", 5, null],
    ["nothing", "hello", 5, null],
    ["the caret before the slash", "/ren", 0, null],
    ["an email", "a@b", 3, null],
    ["an at sign alone at the start", "@", 1, { trigger: "mention", anchor: 0, scope: "all", query: "" }],
    ["an at sign in a sentence", "look at @src/a", 14, { trigger: "mention", anchor: 8, scope: "all", query: "src/a" }],
    ["an at sign in a command's arguments", "/review @a", 10, { trigger: "mention", anchor: 8, scope: "all", query: "a" }],
    ["a file prefix", "@file:x", 7, { trigger: "mention", anchor: 0, scope: "files", query: "x" }],
    ["a folder prefix alone", "see @folder:", 12, { trigger: "mention", anchor: 4, scope: "folders", query: "" }],
    ["a skill prefix", "/skill:x", 8, { trigger: "commands", anchor: 0, scope: "skills", query: "x" }],
    ["a cmd prefix", "/cmd:x", 6, { trigger: "commands", anchor: 0, scope: "commands", query: "x" }],
    ["a command prefix", "/command:x", 10, { trigger: "commands", anchor: 0, scope: "commands", query: "x" }],
    ["a commands prefix", "/commands:x", 11, { trigger: "commands", anchor: 0, scope: "commands", query: "x" }],
    ["an unknown prefix is a plain query", "/foo:bar", 8, { trigger: "commands", anchor: 0, scope: "all", query: "foo:bar" }],
    ["an at word ended by a space", "@a ", 3, null],
    ["the caret inside an at word", "x @abc", 4, { trigger: "mention", anchor: 2, scope: "all", query: "a" }],
  ])("%s: %j at %p", (_what, draft, caret, expected) => {
    expect(detectTrigger(draft, caret)).toEqual(expected === null ? null : { ...expected, end: caret });
  });

  test.each<[string, string, readonly string[] | undefined, boolean]>([
    ["a slash in the middle with the names not loaded", "a /zz", undefined, true],
    ["a slash in the middle with an empty query", "a /", ["stop"], true],
    ["a slash in the middle that starts a known name", "a /st", ["stop"], true],
    ["a slash in the middle that is no known name", "a /tmp", ["stop"], false],
    ["a slash at the start is always open", "/tmp", ["stop"], true],
    ["a shell variable", "a $HOME", undefined, false],
    ["a positional shell variable", "a $1", undefined, false],
    ["a skill name", "a $deploy", undefined, true],
    ["a skill name with a capital", "a $Deploy-x", undefined, true],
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

  test.each([
    ["without Shift", { shiftKey: false }],
    ["without Ctrl", { ctrlKey: false }],
    ["while composing", { composing: true }],
  ])("the shortcut needs its chord: %s", (_what, change) => {
    expect(isSkillShortcut({ key: "K", shiftKey: true, ctrlKey: true, metaKey: false, altKey: false, composing: false, ...change })).toBe(false);
  });
});

describe("the picker's transitions", () => {
  const sel = [true, false, true];
  test.each<[string, PickerState, PickerEvent, PickerState]>([
    ["closed: a slash opens the commands", CLOSED, { type: PickerEventType.TextChanged, draft: "/", caret: 1 }, open("commands", "")],
    ["closed: a $ and a letter opens the skills", CLOSED, { type: PickerEventType.TextChanged, draft: "x $a", caret: 4 }, open("skills", "a", { anchor: 2 })],
    ["closed: plain text stays closed", CLOSED, { type: PickerEventType.TextChanged, draft: "hi", caret: 2 }, CLOSED],
    ["closed: an amount stays closed", CLOSED, { type: PickerEventType.TextChanged, draft: "$5", caret: 2 }, CLOSED],
    ["closed: the shortcut opens the skills at the caret", CLOSED, { type: PickerEventType.ShortcutOpened, caret: 7 }, open("skills", "", { source: "shortcut", anchor: 7 })],
    ["closed: arrows mean nothing", CLOSED, { type: PickerEventType.Moved, step: 1, selectable: sel }, CLOSED],
    ["closed: Escape", CLOSED, { type: PickerEventType.Escape }, CLOSED],
    ["open: typing narrows the query and resets the row", open("commands", "re", { index: 2 }), { type: PickerEventType.TextChanged, draft: "/ren", caret: 4 }, open("commands", "ren")],
    ["open: the same text changes nothing", open("commands", "ren", { index: 2 }), { type: PickerEventType.TextChanged, draft: "/ren", caret: 4 }, open("commands", "ren", { index: 2 })],
    ["open: a space ends the token", open("commands", "rename"), { type: PickerEventType.TextChanged, draft: "/rename ", caret: 8 }, CLOSED],
    ["open: deleting the slash closes", open("commands", ""), { type: PickerEventType.TextChanged, draft: "", caret: 0 }, CLOSED],
    ["open: down skips what cannot be chosen", open("commands", "", { index: 0 }), { type: PickerEventType.Moved, step: 1, selectable: sel }, open("commands", "", { index: 2 })],
    ["open: down wraps", open("commands", "", { index: 2 }), { type: PickerEventType.Moved, step: 1, selectable: sel }, open("commands", "", { index: 0 })],
    ["open: up wraps", open("commands", "", { index: 0 }), { type: PickerEventType.Moved, step: -1, selectable: sel }, open("commands", "", { index: 2 })],
    ["open: nothing to choose, nothing moves", open("commands", "", { index: 0 }), { type: PickerEventType.Moved, step: 1, selectable: [false, false] }, open("commands", "", { index: 0 })],
    ["open: Escape on a typed token dismisses it", open("skills", "a", { anchor: 3 }), { type: PickerEventType.Escape }, dismissed("skills", 3)],
    ["open: Escape on the shortcut closes it", open("skills", "a", { source: "shortcut" }), { type: PickerEventType.Escape }, CLOSED],
    ["open: the box blurring closes a typed picker", open("commands", "r"), { type: PickerEventType.BoxBlurred }, CLOSED],
    ["open: the box blurring leaves the shortcut's", open("skills", "", { source: "shortcut" }), { type: PickerEventType.BoxBlurred }, open("skills", "", { source: "shortcut" })],
    ["open: the search blurring closes the shortcut's", open("skills", "", { source: "shortcut" }), { type: PickerEventType.SearchBlurred }, CLOSED],
    ["open: the search blurring leaves a typed picker", open("commands", "r"), { type: PickerEventType.SearchBlurred }, open("commands", "r")],
    ["open: the shortcut's own search is typed", open("skills", "", { source: "shortcut" }), { type: PickerEventType.Typed, query: "pd" }, open("skills", "pd", { source: "shortcut" })],
    ["open: the text behind the shortcut's picker is not its business", open("skills", "", { source: "shortcut", anchor: 3 }), { type: PickerEventType.TextChanged, draft: "abc", caret: 3 }, open("skills", "", { source: "shortcut", anchor: 3 })],
    ["open: a choice closes it", open("commands", "r"), { type: PickerEventType.Chosen }, CLOSED],
    ["dismissed: typing on the same token stays shut", dismissed("commands"), { type: PickerEventType.TextChanged, draft: "/rena", caret: 5 }, dismissed("commands")],
    ["dismissed: the token gone closes it", dismissed("commands"), { type: PickerEventType.TextChanged, draft: "/rename ", caret: 8 }, CLOSED],
    ["dismissed: a new trigger opens", dismissed("commands"), { type: PickerEventType.TextChanged, draft: "/rename $s", caret: 10 }, open("skills", "s", { anchor: 8 })],
    ["dismissed: the shortcut still opens", dismissed("skills", 2), { type: PickerEventType.ShortcutOpened, caret: 4 }, open("skills", "", { source: "shortcut", anchor: 4 })],
    ["closed: an at sign opens the mentions", CLOSED, { type: PickerEventType.TextChanged, draft: "see @a", caret: 6 }, open("mention", "a", { anchor: 4 })],
    ["closed: a scope prefix opens with its scope", CLOSED, { type: PickerEventType.TextChanged, draft: "/skill:p", caret: 8 }, open("commands", "p", { scope: "skills" })],
    ["open: a scope change resets the row and keeps the trigger", open("commands", "", { index: 2 }), { type: PickerEventType.TextChanged, draft: "/cmd:", caret: 5 }, open("commands", "", { scope: "commands" })],
    ["open: the same scope and query change nothing", open("mention", "a", { scope: "files", index: 2 }), { type: PickerEventType.TextChanged, draft: "@file:a", caret: 7 }, open("mention", "a", { scope: "files", index: 2 })],
    ["open: a query change within a scope resets the row", open("mention", "a", { scope: "files", index: 2 }), { type: PickerEventType.TextChanged, draft: "@file:ab", caret: 8 }, open("mention", "ab", { scope: "files" })],
    ["dismissed: the same mention token stays shut", dismissed("mention", 4), { type: PickerEventType.TextChanged, draft: "see @ab", caret: 7 }, dismissed("mention", 4)],
    ["open mid-text: the caret leaves the token, it closes", open("skills", "s", { anchor: 6 }), { type: PickerEventType.CaretMoved, draft: "hello /s world", caret: 3 }, CLOSED],
    ["open mid-text: the caret moves inside the token, the query follows", open("commands", "sk", { anchor: 6, index: 1 }), { type: PickerEventType.CaretMoved, draft: "hello /sk world", caret: 8 }, open("commands", "s", { anchor: 6 })],
    ["closed: a caret move does not open a token", CLOSED, { type: PickerEventType.CaretMoved, draft: "hello /s", caret: 8 }, CLOSED],
    ["dismissed: the caret stays in the token, it stays shut", dismissed("commands", 6), { type: PickerEventType.CaretMoved, draft: "hello /sk", caret: 9 }, dismissed("commands", 6)],
    ["dismissed: the caret leaves the token, it closes", dismissed("commands", 6), { type: PickerEventType.CaretMoved, draft: "hello /sk", caret: 2 }, CLOSED],
    ["typing in a second place opens it for that token", CLOSED, { type: PickerEventType.TextChanged, draft: "$a and /b", caret: 9 }, open("commands", "b", { anchor: 7 })],
    ["dismissed: Esc on one token, a second token opens", dismissed("skills", 0), { type: PickerEventType.TextChanged, draft: "$a and /b", caret: 9 }, open("commands", "b", { anchor: 7 })],
    ["dismissed: arrows mean nothing", dismissed("commands"), { type: PickerEventType.Moved, step: 1, selectable: sel }, dismissed("commands")],
  ])("%s", (_what, state, event, next) => {
    expect(reducePicker(state, event)).toEqual(next);
  });

  test("every event type has an answer in every state", () => {
    const events: PickerEvent[] = [
      { type: PickerEventType.TextChanged, draft: "/a", caret: 2 },
      { type: PickerEventType.CaretMoved, draft: "/a", caret: 2 },
      { type: PickerEventType.ShortcutOpened, caret: 0 },
      { type: PickerEventType.Typed, query: "q" },
      { type: PickerEventType.Moved, step: 1, selectable: [true] },
      { type: PickerEventType.Escape },
      { type: PickerEventType.BoxBlurred },
      { type: PickerEventType.SearchBlurred },
      { type: PickerEventType.Chosen },
    ];
    expect(new Set(events.map((event) => event.type))).toEqual(new Set(Object.values(PickerEventType)));
    for (const state of [CLOSED, open("commands", ""), dismissed("commands")]) {
      for (const event of events) {
        expect(reducePicker(state, event)).toBeDefined();
      }
    }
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
    ["Shift+Enter is a new line", facts("Enter", { shiftKey: true }), "row", "pass"],
    ["Tab with a row", facts("Tab"), "row", "insert"],
    ["Tab while loading", facts("Tab"), "loading", "pass"],
    ["Tab with no row", facts("Tab"), "none", "pass"],
    ["Escape", facts("Escape"), "none", "close"],
    ["a letter", facts("a"), "row", "pass"],
    ["Enter while composing (IME)", facts("Enter", { composing: true }), "row", "pass"],
    ["Escape while composing", facts("Escape", { composing: true }), "row", "pass"],
    ["Ctrl+Enter", facts("Enter", { ctrlKey: true }), "row", "pass"],
  ])("%s is %s", (_what, key, rows, expected) => {
    expect(pickerKeyOf(key, rows)).toBe(expected);
  });

  test.each<[string, boolean, PickerRowsSource, PickerRows]>([
    ["a row wins over loading", true, { from: "list", status: "loading" }, "row"],
    ["a loading list", false, { from: "list", status: "loading" }, "loading"],
    ["a refreshing list without a row", false, { from: "list", status: "refreshing" }, "loading"],
    ["an empty list", false, { from: "list", status: "empty" }, "none"],
    ["a failed list", false, { from: "list", status: "failed" }, "none"],
    ["a ready list without a match", false, { from: "list", status: "ready" }, "none"],
    ["a search that waits or runs", false, { from: "search", view: "loading" }, "loading"],
    ["a search with no hit", false, { from: "search", view: "empty" }, "none"],
  ])("%s gives %s", (_what, hasRow, source, expected) => {
    expect(pickerRowsOf(hasRow, source)).toBe(expected);
  });
});

describe("what a choice does", () => {
  test.each<[string, PickerTrigger, Pickable, "choose" | "insert", boolean, Choice, boolean?]>([
    ["a skill is inserted", "skills", { name: "pdf-report", requiredArguments: 0 }, "choose", true, { kind: ChoiceKind.Insert, token: "$pdf-report " }],
    ["a skill with Tab", "skills", { name: "pdf-report", requiredArguments: 0 }, "insert", true, { kind: ChoiceKind.Insert, token: "$pdf-report " }],
    ["a command with arguments to give is inserted", "commands", { name: "rename", requiredArguments: 1 }, "choose", true, { kind: ChoiceKind.Insert, token: "/rename " }],
    ["a command with none runs on Enter", "commands", { name: "stop", requiredArguments: 0 }, "choose", true, { kind: ChoiceKind.Run, text: "/stop", inline: false }],
    ["in the middle, a command with none runs on Enter and keeps the rest", "commands", { name: "stop", requiredArguments: 0 }, "choose", true, { kind: ChoiceKind.Run, text: "/stop", inline: true }, false],
    ["in the middle, a command with arguments leads the draft", "commands", { name: "rename", requiredArguments: 1 }, "choose", true, { kind: ChoiceKind.Lead, name: "rename" }, false],
    ["in the middle, Tab leads the draft", "commands", { name: "stop", requiredArguments: 0 }, "insert", true, { kind: ChoiceKind.Lead, name: "stop" }, false],
    ["in the middle, a skill is still inserted", "commands", { name: "pdf", requiredArguments: 0, kind: "skill" }, "choose", true, { kind: ChoiceKind.Insert, token: "$pdf " }, false],
    ["a command with none is inserted by Tab", "commands", { name: "stop", requiredArguments: 0 }, "insert", true, { kind: ChoiceKind.Insert, token: "/stop " }],
    ["without a session nothing runs", "commands", { name: "stop", requiredArguments: 0 }, "choose", false, { kind: ChoiceKind.Insert, token: "/stop " }],
    ["a skill from the slash list is inserted, never run", "commands", { name: "pdf", requiredArguments: 0, kind: "skill" }, "choose", true, { kind: ChoiceKind.Insert, token: "$pdf " }],
    ["a command row from the slash list runs as before", "commands", { name: "stop", requiredArguments: 0, kind: "command" }, "choose", true, { kind: ChoiceKind.Run, text: "/stop", inline: false }],
    ["a file is inserted by its absolute path", "mention", { name: "p.ts", requiredArguments: 0, kind: "file", path: "/w/src/p.ts" }, "choose", true, { kind: ChoiceKind.Insert, token: "@/w/src/p.ts " }],
    ["a path with a space is quoted", "mention", { name: "c.ts", requiredArguments: 0, kind: "folder", path: "C:/a b/c.ts" }, "insert", true, { kind: ChoiceKind.Insert, token: '@"C:/a b/c.ts" ' }],
  ])("%s", (_what, trigger, row, how, canRun, expected, leading = true) => {
    expect(choiceOf(trigger, row, how, canRun, leading)).toEqual(expected);
  });

  test.each([
    ["a token replaces the word", "use $pd now", 4, 7, "$pdf-report ", "use $pdf-report now", 15],
    ["a command replaces the first word", "/re", 0, 3, "/rename ", "/rename ", 8],
    ["at the caret of the shortcut, after a word", "hello", 5, 5, "$pdf ", "hello $pdf ", 11],
    ["at the start", "", 0, 0, "$pdf ", "$pdf ", 5],
    ["in the middle: the rest stays, the caret is after the token", "hello $s world", 6, 8, "$pdf ", "hello $pdf world", 10],
    ["in the middle, a space already follows: no second space", "a /s b", 2, 4, "$pdf ", "a $pdf b", 6],
    ["in the middle of a word: the rest follows the token", "a $sx", 2, 4, "$pdf ", "a $pdf x", 7],
  ])("insertion: %s", (_what, draft, anchor, caret, token, text, at) => {
    expect(insertToken(draft, anchor, caret, token)).toEqual({ text, caret: at });
  });

  test.each([
    ["the token alone", "asd /", 4, 5, "asd ", 4],
    ["a space on each side: one goes", "asd / more", 4, 5, "asd more", 4],
    ["the token ends a word", "asd /st more", 4, 7, "asd more", 4],
    ["at the start", "/st more", 0, 3, " more", 0],
  ])("the token out of the draft: %s", (_what, draft, anchor, caret, text, at) => {
    expect(withoutToken(draft, anchor, caret)).toEqual({ text, caret: at });
  });

  test.each([
    ["an empty box", "", "stop", "/stop "],
    ["text that is not a command", "hello", "stop", "/stop hello"],
    ["a command already there is replaced, its arguments kept", "/ren Quarterly", "rename", "/rename Quarterly"],
    ["only the word", "/ren", "rename", "/rename "],
  ])("a command from the menu into %s", (_what, draft, name, text) => {
    expect(commandInDraft(draft, name).text).toBe(text);
  });
});

const item = (change: Partial<CommandItem>): CommandItem =>
  ({
    id: "x", name: "x", namespace: null, description: "", kind: "action", arguments: [], argumentHint: "", plugin: null, origin: "builtin", enabled: true, disabledReason: null, allowed: true, requires: "view", access: "read",
    confirm: false, override: false, standing: "active", clientAction: null, model: null, allowedTools: null, ...change,
  }) as CommandItem;

describe("rows", () => {
  test.each<[string, Partial<CommandItem>, boolean, string | null]>([
    ["a plain command", {}, true, null],
    ["off in the working folder", { enabled: false, disabledReason: "workspace_off" }, false, reasonText("workspace_off")],
    ["colliding", { standing: "colliding", enabled: false, disabledReason: "colliding" }, false, reasonText("colliding")],
    ["not allowed", { allowed: false }, false, "You are not allowed to run it here"],
    ["off with no reason given", { enabled: false }, false, "Turned off"],
  ])("%s: selectable %p", (_what, change, selectable, reason) => {
    const row = commandRow(item(change));
    expect([row.selectable, row.reason]).toEqual([selectable, reason]);
  });

  test("required arguments are counted, and the hint is the engine's", () => {
    const row = commandRow(item({ name: "label", argumentHint: "<key>=<value>", arguments: [{ name: "pair", description: "", required: true, type: "string" }, { name: "note", description: "", required: false, type: "string" }] }));
    expect([row.requiredArguments, row.hint]).toEqual([1, "<key>=<value>"]);
  });

  const rows = [item({ name: "archive", description: "Close it" }), item({ name: "git:status", namespace: "git", description: "Say what changed" }), item({ name: "rename", description: "Give a new title to the archive" })].map(commandRow);
  test.each([
    ["", ["archive", "git:status", "rename"]],
    ["ren", ["rename"]],
    ["ARCH", ["archive", "rename"]], // the name first, then the description
    ["git", ["git:status"]],
    ["changed", ["git:status"]],
    ["zzz", []],
  ])("search %j finds %j", (query, names) => {
    expect(filterRows(rows, query).map((row) => row.name)).toEqual(names);
  });

  test("the menu groups by origin in a fixed order and drops empty groups", () => {
    const grouped = groupByOrigin([item({ name: "a", origin: "workspace" }), item({ name: "b", origin: "builtin" }), item({ name: "c", origin: "user" })].map(commandRow));
    expect(grouped.map((group) => group.origin)).toEqual(["builtin", "user", "workspace"]);
  });

  test("a skill row has no kind or origin and can always be chosen", () => {
    expect(skillRow({ name: "pdf", description: "d", loading: "on_demand", plugin: null, origin: "user", editable: false, referenceCount: 0, brokenCount: 0, inputs: [{ name: "title", description: "" }] })).toMatchObject({ kind: "skill", badge: "", origin: "", selectable: true, hint: "<title>" });
  });
});
