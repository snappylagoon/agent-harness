import { AstBuilder, GherkinClassicTokenMatcher, Parser } from "@cucumber/gherkin";
import { IdGenerator } from "@cucumber/messages";
import type { Examples } from "@cucumber/messages";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const LIVE_DIR = `${import.meta.dir}/../../bdd/features/live`;
const GATE_TAG = "@gate";
const GATE_ROW = ["own", "bedrock"];

function examplesOf(file: string): { outline: string; examples: Examples }[] {
  const parser = new Parser(new AstBuilder(IdGenerator.uuid()), new GherkinClassicTokenMatcher());
  const feature = parser.parse(readFileSync(`${LIVE_DIR}/${file}`, "utf8")).feature;
  return (feature?.children ?? []).flatMap((child) =>
    (child.scenario?.examples ?? []).map((examples) => ({ outline: child.scenario!.name, examples })),
  );
}

const rowsOf = (examples: Examples): string[][] => examples.tableBody.map((row) => row.cells.map((cell) => cell.value));

describe.each(["sub_agents.feature", "jobs.feature"])("gate tags in %s", (file) => {
  const all = examplesOf(file);
  const gated = all.filter(({ examples }) => examples.tags.some((tag) => tag.name === GATE_TAG));
  const rest = all.filter((one) => !gated.includes(one));

  test("every outline has one @gate block", () => {
    const outlines = new Set(all.map((one) => one.outline));
    expect(outlines.size).toBeGreaterThan(0);
    expect(gated.map((one) => one.outline).sort()).toEqual([...outlines].sort());
  });

  test("each @gate block is the single row own + bedrock", () => {
    for (const { examples } of gated) {
      expect(examples.tableHeader?.cells.map((cell) => cell.value)).toEqual(["harness", "provider"]);
      expect(rowsOf(examples)).toEqual([GATE_ROW]);
    }
  });

  test("no row outside @gate is own + bedrock", () => {
    for (const { examples } of rest) {
      expect(rowsOf(examples)).not.toContainEqual(GATE_ROW);
    }
  });
});
