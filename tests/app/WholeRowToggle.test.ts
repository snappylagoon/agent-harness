import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A row with a disclosure toggles from its whole width, not only from its text: the trigger of a trace row and the header of an agent message are full-width
// buttons (the chevron stays next to the text). Class strings are read from the sources (happy-dom has no layout).

const APP = ["agent", "harness", "app"].join("-");
const SRC = join(import.meta.dir, "..", "..", "apps", APP, "src");
const lineWith = (file: string, needle: string): string => readFileSync(join(SRC, file), "utf8").split("\n").find((line) => line.includes(needle)) ?? "";

describe("the whole row toggles", () => {
  test.each([
    ["the trigger of a trace row (tool, thought, Worked for, sub-agent headline)", "components/ui/trace.tsx", "group/trace-collapsible-trigger"],
    ["the header of an agent message", "features/chat/MessageBubble.tsx", "aria-expanded={open === true}"],
  ])("%s is full width", (_name, file, needle) => {
    const line = lineWith(file, needle);
    expect(line).toContain("w-full");
    expect(line).not.toContain("w-fit");
  });
});
