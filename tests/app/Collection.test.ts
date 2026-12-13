import { describe, expect, test } from "bun:test";

import { matchesSearch, readView, viewStorageKey, writeView } from "@agent-harness/app/features/settings/Collection";

// The search and the remembered view of the collections in the settings (the Skills and MCP servers tabs).

describe("what a search matches", () => {
  test.each<[what: string, search: string, texts: string[], expected: boolean]>([
    ["nothing typed matches everything", "", ["docs"], true],
    ["only spaces match everything", "   ", ["docs"], true],
    ["a part of a word", "ocs", ["docs"], true],
    ["capitals do not matter", "DOCS", ["docs"], true],
    ["every word must be there", "docs files", ["docs", "files"], true],
    ["...in any of the texts, in any order", "files docs", ["docs", "https://x.example/mcp", "files"], true],
    ["a word that is nowhere", "docs nothing", ["docs"], false],
    ["no text at all", "docs", [], false],
  ])("%s", (_what, search, texts, expected) => {
    expect(matchesSearch(search, ...texts)).toBe(expected);
  });
});

const memory = (): Pick<Storage, "getItem" | "setItem"> => {
  const held = new Map<string, string>();
  return { getItem: (key) => held.get(key) ?? null, setItem: (key, value) => void held.set(key, value) };
};

describe("the remembered view", () => {
  test("is the list until a person chooses the grid, per collection", () => {
    const store = memory();
    expect(readView("skills", store)).toBe("list");
    writeView("skills", "grid", store);
    expect(readView("skills", store)).toBe("grid");
    expect(readView("mcp", store)).toBe("list");
    writeView("skills", "list", store);
    expect(readView("skills", store)).toBe("list");
  });

  test("a value that is neither is the list, and a storage that is missing or throws is not an error", () => {
    const store = memory();
    store.setItem(viewStorageKey("skills"), "tiles");
    expect(readView("skills", store)).toBe("list");
    expect(readView("skills", null)).toBe("list");
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readView("skills", blocked)).toBe("list");
    expect(() => writeView("skills", "grid", blocked)).not.toThrow();
    expect(() => writeView("skills", "grid", null)).not.toThrow();
  });
});
