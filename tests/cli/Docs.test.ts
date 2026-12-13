import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { COMMANDS } from "@agent-harness/cli";

import { ROOT } from "../guards/SourceScan";
import { commandLabel, labelsOf, renderTable, tableBlock } from "./DocTable";

const DOC = readFileSync(join(ROOT, "docs", "CLI.md"), "utf8");

/** The three ways the doc can drift from the table, as the messages a failing check would give. */
function problems(doc: string): string[] {
  const block = tableBlock(doc);
  if (block === null) {
    return ["the markers are missing"];
  }
  const listed = new Set(labelsOf(block));
  const real = new Set(COMMANDS.map(commandLabel));
  return [
    ...[...real].filter((label) => !listed.has(label)).map((label) => `missing from the doc: ${label}`),
    ...[...listed].filter((label) => !real.has(label)).map((label) => `no such command: ${label}`),
    ...(block === renderTable(COMMANDS) ? [] : ["the table differs from the generated one: run bun scripts/CliDocTable.ts --write"]),
  ];
}

describe("docs/CLI.md Commands table", () => {
  test("has the generated table between its markers", () => {
    expect(tableBlock(DOC)).not.toBeNull();
  });

  test("lists every command of the table", () => {
    expect(problems(DOC).filter((line) => line.startsWith("missing"))).toEqual([]);
  });

  test("lists no command that does not exist", () => {
    expect(problems(DOC).filter((line) => line.startsWith("no such"))).toEqual([]);
  });

  test("is the text the generator makes", () => {
    expect(tableBlock(DOC)).toBe(renderTable(COMMANDS));
  });

  test("the check fails on a doctored doc", () => {
    const block = tableBlock(DOC)!;
    const firstRow = block.split("\n")[2]!;
    expect(problems(DOC.replace(`${firstRow}\n`, ""))[0]).toStartWith("missing from the doc");
    expect(problems(DOC.replace(block, `${block}\n| \`bogus thing\` | Not real |`))).toContain("no such command: bogus thing");
    expect(problems(DOC.replace(block, block.replace("| Does |", "| Does edited |"))).join("\n")).toContain("differs");
  });
});
