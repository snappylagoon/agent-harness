import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import { TextSourceKind } from "@agent-harness/protocol/TextSourceKind";
import { launchApi, sendAndRead, stopApi } from "./SourceWireSupport";
import type { Part } from "./SourceWireSupport";


afterEach(stopApi, 30_000);

const launch = () =>
  launchApi((dir, slash) => {
    mkdirSync(join(dir, "user-prompts"), { recursive: true });
    writeFileSync(join(dir, "user-prompts", "review.md"), "---\ndescription: Review it\narguments:\n  - name: focus\n    description: where\n---\nReview the changes. $focus");
    return `  - { id: user-prompts-directory, module: "@agent-harness/plugin-prompts/UserDirectory", options: { directory: "${slash}/user-prompts" } }
`;
  });

const LINE = "!review src/a.ts";
const PROMPT_BLOCK = "\n\n[Prompt: review]\nReview the changes. src/a.ts\n[/Prompt]";
const stored: Part[] = [
  { kind: "text", text: LINE },
  { kind: "text", text: PROMPT_BLOCK, source: { kind: TextSourceKind.Prompt, name: "review" } },
];

const withoutNotes = (parts: Part[]): Part[] => parts.filter((part) => !part.text?.startsWith("<note "));

describe("a user prompt pill, read back over HTTP", () => {
  test.each<[name: string, message: string, expandMentions: boolean, references: { kind: ContextReferenceKind; id: string }[] | undefined, expected: Part[]]>([
    ["a !prompt mention with arguments", LINE, true, undefined, stored],
    ["a typed prompt reference pill with expandMentions false", "check this", false, [{ kind: ContextReferenceKind.Prompt, id: "review" }], [{ kind: "text", text: "check this" }, { kind: "text", text: "\n\n[Prompt: review]\nReview the changes. \n[/Prompt]", source: { kind: TextSourceKind.Prompt, name: "review" } }]],
    ["off by default: !prompt is literal text when expandMentions is false", LINE, false, undefined, [{ kind: "text", text: LINE }]],
    ["a slash /review is literal text, never expanded", "/review src/a.ts", true, undefined, [{ kind: "text", text: "/review src/a.ts" }]],
  ])("%s", async (_name, message, expandMentions, references, expected) => {
    const { parts } = await sendAndRead(await launch(), message, { expandMentions, ...(references === undefined ? {} : { references }) });
    for (const one of parts) {
      expect(withoutNotes(one)).toEqual(expected);
    }
  }, 60_000);
});
