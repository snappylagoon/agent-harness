import { describe, expect, test } from "bun:test";

import { AT, MentionScope, SCOPE_PREFIXES, SLASH, mentionToken, parseMention, quotePath } from "@agent-harness/app/features/chat/MentionSyntax";
import type { Sigil } from "@agent-harness/app/features/chat/MentionSyntax";

describe("the scope prefixes", () => {
  test.each<[Sigil, string, MentionScope]>([
    [SLASH, "s:pdf", MentionScope.Skills],
    [SLASH, "skill:pdf", MentionScope.Skills],
    [SLASH, "p:rev", MentionScope.Prompts],
    [SLASH, "prompt:rev", MentionScope.Prompts],
    [SLASH, "c:ren", MentionScope.Commands],
    [SLASH, "cmd:ren", MentionScope.Commands],
    [SLASH, "command:ren", MentionScope.Commands],
    [SLASH, "commands:ren", MentionScope.Commands],
    [SLASH, "f:src", MentionScope.FilesAll],
    [SLASH, "file:a.ts", MentionScope.Files],
    [SLASH, "folder:src", MentionScope.Folders],
    [AT, "file:a.ts", MentionScope.Files],
    [AT, "folder:src", MentionScope.Folders],
  ])("%s%s narrows to %s and the prefix is not in the query", (sigil, word, scope) => {
    const result = parseMention(sigil, word);
    expect(result.scope).toBe(scope);
    expect(result.query).toBe(word.slice(word.indexOf(":") + 1));
  });

  test("every prefix of the table is parsed", () => {
    for (const sigil of [SLASH, AT] as const) {
      for (const [prefix, scope] of Object.entries(SCOPE_PREFIXES[sigil])) {
        expect(parseMention(sigil, `${prefix}q`)).toEqual({ scope, query: "q" });
      }
    }
  });

  test.each<[Sigil, string, MentionScope, string]>([
    [SLASH, "SKILL:Pdf", MentionScope.Skills, "Pdf"],
    [AT, "Folder:Src", MentionScope.Folders, "Src"],
    [SLASH, "", MentionScope.All, ""],
    [SLASH, "ren", MentionScope.All, "ren"],
    [SLASH, "foo:bar", MentionScope.All, "foo:bar"],
    [AT, "skill:x", MentionScope.FilesAll, "skill:x"],
    [SLASH, "skill:", MentionScope.Skills, ""],
  ])("%s %j: scope %s, query %j", (sigil, word, scope, query) => {
    expect(parseMention(sigil, word)).toEqual({ scope, query });
  });
});

describe("paths in the draft", () => {
  test.each([
    ["/a/b.ts", "/a/b.ts", "@/a/b.ts "],
    ["C:/a b/c.ts", '"C:/a b/c.ts"', '@"C:/a b/c.ts" '],
    ["/tab\there", '"/tab\there"', '@"/tab\there" '],
  ])("%j is quoted %j and inserted as %j", (path, quoted, token) => {
    expect(quotePath(path)).toBe(quoted);
    expect(mentionToken(path)).toBe(token);
  });
});
