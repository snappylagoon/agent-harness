import { describe, expect, test } from "bun:test";

import { loadCurrentProject, PROJECT_KEY, saveCurrentProject, type ProjectStore } from "@agent-harness/app/features/sidebar/CurrentProject";

const KEY = PROJECT_KEY;
const memory = (initial: Record<string, string> = {}): ProjectStore & { data: Record<string, string> } => {
  const data = { ...initial };
  return { data, getItem: (key) => data[key] ?? null, setItem: (key, value) => void (data[key] = value), removeItem: (key) => void delete data[key] };
};
const blocked: ProjectStore = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("the current project", () => {
  test.each([
    ["nothing stored", undefined, null],
    ["a project id", "p_1", "p_1"],
    ["an empty value", "", null],
    ["blanks", "  ", null],
  ] as const)("read with %s gives %p", (_name, stored, expected) => {
    expect(loadCurrentProject(memory(stored === undefined ? {} : { [KEY]: stored }))).toBe(expected);
  });

  test("a blocked storage reads as none and does not throw on save", () => {
    expect(loadCurrentProject(blocked)).toBeNull();
    expect(() => saveCurrentProject("p_1", blocked)).not.toThrow();
  });

  test("save keeps an id and forgets it for none", () => {
    const store = memory();
    saveCurrentProject("p_2", store);
    expect(loadCurrentProject(store)).toBe("p_2");
    saveCurrentProject(null, store);
    expect(KEY in store.data).toBe(false);
    expect(loadCurrentProject(store)).toBeNull();
  });
});
