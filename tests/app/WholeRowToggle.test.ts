import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";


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
