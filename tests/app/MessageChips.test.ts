import { expect, test } from "bun:test";

import { splitMessageText } from "@agent-harness/app/features/chat/MessageChips";
import type { MessageSegment } from "@agent-harness/app/features/chat/MessageChips";

const known = { skills: new Set(["review"]), paths: new Set(["src/a.ts", "my docs/x.md", "src"]), folders: new Set(["src"]) };
const t = (text: string): MessageSegment => ({ type: "text", text });
const chip = (kind: "skill" | "file" | "folder", id: string, label: string, raw: string): MessageSegment => ({ type: "chip", kind, id, label, raw });

test.each<[string, string, readonly MessageSegment[]]>([
  ["empty text", "", []],
  ["known skill", "run $review now", [t("run "), chip("skill", "review", "review", "$review"), t(" now")]],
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
