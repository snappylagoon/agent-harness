import { expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { DATA_TAGS, neutral, saidBlock, transcript } from "@agent-harness/core/operations/Inputs";
import { StepRegistry } from "../../Gherkin";

/** The world of the data-block scenarios: the transcript last written. */
export class DataBlockWorld {
  written = "";

  async dispose(): Promise<void> {}
}

export const dataBlockSteps = new StepRegistry<DataBlockWorld>();
const steps = dataBlockSteps;

// A scenario writes a line break as a word, so that no layer between the file and the test reads an escape in it.
function breaksOf(text: string): string {
  return text
    .replaceAll("{CR}", "\r")
    .replaceAll("{LF}", "\n")
    .replaceAll("{LS}", String.fromCharCode(0x2028))
    .replaceAll("{PS}", String.fromCharCode(0x2029))
    .replaceAll("{NEL}", String.fromCharCode(0x85))
    .replaceAll("{FF}", String.fromCharCode(0x0c));
}

steps.step("the tag {word} cannot be written inside data, opened or closed, in any case or spacing", (_world: DataBlockWorld, tag: string) => {
  expect(DATA_TAGS as readonly string[]).toContain(tag);
  const forms = [`</${tag}>`, `</ ${tag} >`, `</${tag.toUpperCase()}>`, `<${tag}>`, `<${tag} id="m1">`, `< / ${tag}${String.fromCharCode(9)}>`];
  const tagged = new RegExp(`<\\s*/?\\s*${tag}(?![\\w-])`, "i");
  for (const form of forms) {
    const clean = neutral(`before ${form} after`);
    expect(clean).not.toMatch(tagged);
    expect(clean).toContain("&lt;");
  }
});

steps.step("a kept message saying {string} is written as a said block", (_world: DataBlockWorld, text: string) => {
  const block = saidBlock("m1", breaksOf(text));
  const lines = block.split("\n");
  // one opening line and one closing line: whatever the message says, no other tag of ours is in the block
  expect(lines[0]).toBe('<said id="m1">');
  expect(lines.at(-1)).toBe("</said>");
  const inside = lines.slice(1, -1).join("\n");
  expect(inside).not.toMatch(/<\s*\/?\s*said/i);
});

steps.step("a kept message with the id {string} is written as a said block", (_world: DataBlockWorld, id: string) => {
  const block = saidBlock(id, "hello");
  expect(block.split("\n")[0]).toBe(`<said id=${JSON.stringify(neutral(id))}>`);
  expect(block.split("\n")).toHaveLength(3);
});

steps.step("a message saying {string} is written in a transcript", (world: DataBlockWorld, text: string) => {
  world.written = transcript([aiMessageFromText(AiRole.USER, breaksOf(text), { id: "m1" })]);
});

steps.step("the transcript has {int} line that starts a message", (world: DataBlockWorld, count: number) => {
  const breaks = new RegExp(String.raw`\r\n|[\r\n\v\f\u0085  ]`);
  const starts = world.written.split(breaks).filter((line) => /^\[[^\]]*\] (user|assistant|system):/.test(line));
  expect(starts).toHaveLength(count);
});

steps.step("every tag written around data in the sources is one of ours", () => {
  const root = join(import.meta.dir, "..", "..", "..", "..", "packages");
  const files = [
    ...new Bun.Glob("core/src/operations/*.ts").scanSync(root),
    ...new Bun.Glob("agent/src/default/nodes/*.ts").scanSync(root),
  ];
  const found = new Set<string>();
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    // a tag opening a block of a prompt: <name> or <name id=...> followed by the new line of the template
    for (const match of source.matchAll(/<([a-z_]+)(?: id=[^>]*)?>(?:\\n|\n)/g)) {
      found.add(match[1] as string);
    }
  }
  expect([...found].filter((tag) => !(DATA_TAGS as readonly string[]).includes(tag))).toEqual([]);
  expect(found.size).toBeGreaterThan(5);
});
