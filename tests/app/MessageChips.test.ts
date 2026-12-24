import { expect, test } from "bun:test";

import { mergeMessageReferences, splitMessageText } from "@agent-harness/app/features/chat/MessageChips";
import { issueLinkToken, referencesForSend } from "@agent-harness/app/features/editor/ReferenceTokens";
import type { MessageSegment } from "@agent-harness/app/features/chat/MessageChips";

const known = { skills: new Set(["review"]), prompts: new Set(["delegate"]), paths: new Set(["src/a.ts", "my docs/x.md", "src"]), folders: new Set(["src"]) };
const t = (text: string): MessageSegment => ({ type: "text", text });
const chip = (kind: "skill" | "prompt" | "file" | "folder" | "issue", id: string, label: string, raw: string): MessageSegment => ({ type: "chip", kind, id, label, raw });

test.each<[string, string, readonly MessageSegment[]]>([
  ["empty text", "", []],
  ["known skill", "run $review now", [t("run "), chip("skill", "review", "review", "$review"), t(" now")]],
  ["known prompt", "run !delegate now", [t("run "), chip("prompt", "delegate", "delegate", "!delegate"), t(" now")]],
  ["unknown prompt stays text", "!important", [t("!important")]],
  ["unknown skill stays text", "$nope", [t("$nope")]],
  ["$20k stays text", "pay $20k", [t("pay $20k")]],
  ["a$b stays text", "a$b", [t("a$b")]],
  ["path label is the base name", "@src/a.ts", [chip("file", "src/a.ts", "a.ts", "@src/a.ts")]],
  ["quoted path with spaces", '@"my docs/x.md" ok', [chip("file", "my docs/x.md", "x.md", '@"my docs/x.md"'), t(" ok")]],
  ["folder", "@src", [chip("folder", "src", "src/", "@src")]],
  ["two tokens", "$review @src/a.ts", [chip("skill", "review", "review", "$review"), t(" "), chip("file", "src/a.ts", "a.ts", "@src/a.ts")]],
])("%s", (_name, text, expected) => {
  expect(splitMessageText(text, known)).toEqual(expected);
});

test("persisted message references hydrate @file, @folder and !prompt chips and inline [File #N] attachments", () => {
  const empty = { skills: new Set<string>(), prompts: new Set<string>(), paths: new Set<string>(), folders: new Set<string>() };
  const merged = mergeMessageReferences(empty, [
    { kind: "prompt", id: "review" },
    { kind: "file", id: "/work/Host.ts" },
  ]);
  expect(splitMessageText("!review @/work/Host.ts [File #1]", merged, [{ fileId: "f1", name: "report.pdf" }])).toEqual([
    chip("prompt", "review", "review", "!review"),
    t(" "),
    chip("file", "/work/Host.ts", "Host.ts", "@/work/Host.ts"),
    t(" "),
    { type: "attachment", attachmentKind: "File", number: 1, name: "report.pdf", label: "report.pdf", raw: "[File #1]", fileId: "f1" },
  ]);

  expect(
    splitMessageText(
      "[review](prompt:review) [Host.ts](file:/work/Host.ts) [Image](orca-image:f1) [spec.pdf](attachment:f2)",
      empty,
      [
        { fileId: "f1", name: "shot.png" },
        { fileId: "f2", name: "spec.pdf" },
      ],
    ),
  ).toEqual([
    chip("prompt", "review", "review", "[review](prompt:review)"),
    t(" "),
    chip("file", "/work/Host.ts", "Host.ts", "[Host.ts](file:/work/Host.ts)"),
    t(" "),
    { type: "attachment", attachmentKind: "Image", number: 1, name: "shot.png", label: "Image #1", raw: "[Image](orca-image:f1)", fileId: "f1" },
    t(" "),
    { type: "attachment", attachmentKind: "File", number: 2, name: "spec.pdf", label: "spec.pdf", raw: "[spec.pdf](attachment:f2)", fileId: "f2" },
  ]);
});

test.each<[string, readonly { kind: string; id: string }[] | undefined]>([
  ["persisted references", [{ kind: "issue", id: "owner/repo#41" }]],
  ["a missing references array", undefined],
])("an issue chip renders with %s", (_name, references) => {
  const text = "fix [Login bug](issue:owner/repo#41) please";
  const segments = splitMessageText(text, mergeMessageReferences(known, references as never));
  expect(segments).toEqual([t("fix "), chip("issue", "owner/repo#41", "Login bug", "[Login bug](issue:owner/repo#41)"), t(" please")]);
});

test("an issue token round trips send and reload to the same chip", () => {
  const raw = issueLinkToken("owner/repo#41", "Login [bug]");
  const sent = referencesForSend(raw, known);
  const segments = splitMessageText(raw, mergeMessageReferences(known, sent));
  expect(segments).toEqual([chip("issue", "owner/repo#41", "Login [bug]", raw)]);
  expect(sent).toEqual([{ kind: "issue", id: "owner/repo#41", label: "Login [bug]" }]);
});
