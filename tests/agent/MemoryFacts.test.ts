import { describe, expect, test } from "bun:test";

import { MEMORY_LEAD, factsAsData, statementsIn } from "@agent-harness/agent/tools/Memory";

describe("facts as data", () => {
  test("the statements come back from the text, multi-line ones too", () => {
    const text = factsAsData([{ id: "f1", statement: "Deploys go through the blue pipeline" }, { id: "f2", statement: "Line one\nkey: not a key\n- not an item" }], { semantic: false });
    expect(text.startsWith(`${MEMORY_LEAD}\n\n`)).toBe(true);
    expect(statementsIn(text)).toEqual(["Deploys go through the blue pipeline", "Line one\nkey: not a key\n- not an item"]);
  });

  test("the older JSON text still reads", () => {
    expect(statementsIn(`${MEMORY_LEAD}\n\n${JSON.stringify({ facts: [{ statement: "old" }] }, null, 2)}`)).toEqual(["old"]);
  });

  test.each([["no lead", "facts: []"], ["not data after the lead", `${MEMORY_LEAD}\n\n: : :`]])("%s gives none", (_name, text) => {
    expect(statementsIn(text)).toEqual([]);
  });
});
