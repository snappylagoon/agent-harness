import { describe, expect, test } from "bun:test";

import { buildReferences, caretReferenceWins, fileLinkToken, folderLinkToken, issueLinkToken, PillKind, promptLinkToken, referencesForSend, referenceState, scanReferences, skillLinkToken } from "@agent-harness/app/features/editor/ReferenceTokens";
import type { KnownReferences, ReferenceCatalogue } from "@agent-harness/app/features/editor/ReferenceTokens";

const ids = (text: string) => scanReferences(text).map((token) => `${token.sigil}${token.candidate}:${token.id}`);

describe("scanReferences: a token starts at a word start and ends at whitespace or the end", () => {
  test.each([
    ["$review", ["$skill:review"]],
    ["$Review-2 now", ["$skill:Review-2"]],
    ["$a.b:c_d ", ["$skill:a.b:c_d"]],
    ["$HOME", []],
    ["$MY_VAR_2", []],
    ["$1", []],
    ["$20k", []],
    ["$$", []],
    ["${x}", []],
    ["$(x)", []],
    ["a$b", []],
    ["$review,", []],
    ["@src/a.ts ", ["@path:src/a.ts"]],
    ['@"my dir/a b.ts" x', ["@path:my dir/a b.ts"]],
    ["@scope/pkg", ["@path:scope/pkg"]],
    ["x@y.com", []],
    ["@", []],
    ['@"a b"c', []],
    ["use $review on @a.ts\n$x", ["$skill:review", "@path:a.ts", "$skill:x"]],
    [skillLinkToken("house-style"), ["[skill:house-style"]],
    [promptLinkToken("git:status"), ["[prompt:git:status"]],
    [fileLinkToken("C:/my dir/(auth)/[id].tsx"), ["[path:C:/my dir/(auth)/[id].tsx"]],
    [folderLinkToken("/w/src"), ["[path:/w/src"]],
    ["[Google](https://google.com)", []],
  ])("%j", (text, expected) => expect(ids(text)).toEqual(expected));

  test("the offsets are UTF-16 code units (a non-BMP character counts 2)", () => {
    const text = "😀 $review @a.ts";
    expect(scanReferences(text).map(({ from, to }) => [from, to])).toEqual([[3, 10], [11, 16]]);
    expect(text.slice(3, 10)).toBe("$review");
  });
});

describe("caretReferenceWins: an @ token under the caret wins over a slash", () => {
  test.each([
    ["@src/app/x.ts", 6, true],
    ["@src/app/x.ts", 13, true],
    ["/skill @a.ts", 3, false],
    ["x /y", 4, false],
    ['@"my dir/a b.ts"', 12, true],
    ['@"my d', 6, true],
    ['@"a" /b', 7, false],
    ["$review", 3, false],
  ])("%j at %d", (text, caret, expected) => expect(caretReferenceWins(text, caret)).toBe(expected));
});

const known: KnownReferences = { skills: new Set(["review"]), paths: new Set(["src/a.ts", "src/"]), folders: new Set(["src/"]) };

test("buildReferences keeps the valid ones in order, once each by kind and id", () => {
  expect(buildReferences("$review @src/a.ts $nope @src/ $review @src/a.ts @gone", known)).toEqual([
    { kind: PillKind.Skill, id: "review", label: "review" },
    { kind: PillKind.File, id: "src/a.ts", label: "a.ts" },
    { kind: PillKind.Folder, id: "src/", label: "src/" },
  ]);
});

describe("referenceState", () => {
  const ready: ReferenceCatalogue = { status: "ready", ...known };
  const review = { candidate: "skill", id: "review" } as const;
  const gone = { candidate: "skill", id: "gone" } as const;
  test.each([
    [review, ready, null, "pill"],
    [gone, ready, null, "text"],
    [gone, ready, "pill", "unavailable"],
    [review, { status: "loading" }, null, "text"],
    [review, { status: "loading" }, "pill", "pill"],
    [review, { status: "failed" }, "unavailable", "unavailable"],
  ] as const)("%j with %j after %j is %s", (token, catalogue, previous, expected) => expect(referenceState(token, catalogue, previous)).toBe(expected));
});

describe("referencesForSend: what a send carries next to the text", () => {
  const withQuoted: KnownReferences = { ...known, paths: new Set([...known.paths, "my dir/b.ts"]) };
  test.each([
    ["valid skill and file", "$review @src/a.ts", [], [["skill", "review"], ["file", "src/a.ts"]]],
    ["a duplicate once", "$review $review", [], [["skill", "review"]]],
    ["an unknown token dropped", "$nope @gone", [], []],
    ["an unavailable skill kept", "$nope $review", ["nope"], [["skill", "nope"], ["skill", "review"]]],
    ["an unavailable skill no longer in the text dropped", "$review", ["nope"], [["skill", "review"]]],
    ["shell words are not references", "$HOME $20k", ["HOME", "20k"], []],
    ["a quoted path", '@"my dir/b.ts"', [], [["file", "my dir/b.ts"]]],
    ["a folder", "@src/", [], [["folder", "src/"]]],
    [
      "wikilink pills for file, folder, prompt, skill and attachments",
      `${fileLinkToken("/unindexed/Host.ts")} ${folderLinkToken("/unindexed/pkg")} ${promptLinkToken("review")} ${skillLinkToken("review")} [Image](orca-image:3f7cef0d-a240-402d-a52a-706746dce534) [spec.pdf](attachment:att-99)`,
      [],
      [
        ["file", "/unindexed/Host.ts"],
        ["folder", "/unindexed/pkg"],
        ["prompt", "review"],
        ["skill", "review"],
        ["image", "3f7cef0d-a240-402d-a52a-706746dce534"],
        ["attachment", "att-99"],
      ],
    ],
  ] as const)("%s", (_name, text, unavailable, expected) => {
    expect(referencesForSend(text, withQuoted, unavailable).map((reference) => [reference.kind, reference.id])).toEqual(expected.map((pair) => [...pair]));
  });
});

describe("the issue: scheme", () => {
  const noKnown: KnownReferences = { skills: new Set(), prompts: new Set(), paths: new Set(), folders: new Set() };
  test.each([
    ["a plain key", "#41", "#41"],
    ["an owner and repo key", "owner/repo#41", "owner/repo#41"],
    ["a label with spaces and brackets", "owner/repo#7", "Fix [the] bug"],
    ["a key with spaces", "my team #7", "#7"],
  ])("%s survives scan and send", (_name, key, label) => {
    const text = `see ${issueLinkToken(key, label)} now`;
    const [token] = scanReferences(text);
    expect([token?.explicitKind, token?.id, token?.label]).toEqual([PillKind.Issue, key, label]);
    expect(referencesForSend(text, noKnown)).toEqual([{ kind: "issue", id: key, label }]);
  });

  test("the label defaults to the key and the pill draws without a catalogue", () => {
    expect(issueLinkToken("#41")).toBe("[#41](issue:#41)");
    expect(buildReferences("[#41](issue:#41)", noKnown)).toEqual([{ kind: PillKind.Issue, id: "#41", label: "#41" }]);
  });
});
