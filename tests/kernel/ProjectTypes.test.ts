import { afterEach, describe, expect, test } from "bun:test";

import { bootHarness, detectProjectType, REGISTRY_KEYS } from "@agent-harness/kernel";
import type { IKernel, IProjectTypeEntry } from "@agent-harness/kernel";

// The `projectTypes` registry and `detectProjectType`: types are asked in priority order, the first match wins, a throwing type is skipped.

let kernel: IKernel | undefined;
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

const type = (kind: string | null, priority?: number): IProjectTypeEntry => ({ ...(priority === undefined ? {} : { priority }), detect: () => (kind === null ? null : { kind }) });
const boom: IProjectTypeEntry = { priority: 1, detect: () => { throw new Error("broken"); } };

describe("the projectTypes registry", () => {
  test("is a registry key, and an entry can be registered and removed", async () => {
    kernel = await bootHarness({ plugins: [] });
    expect(REGISTRY_KEYS).toContain("projectTypes");
    const off = kernel.root.projectTypes.register("git", type("git"), kernel.root);
    expect(kernel.root.projectTypes.ids()).toEqual(["git"]);
    expect(kernel.snapshot().registries.projectTypes).toEqual([{ id: "git" }]);
    off();
    expect(kernel.root.projectTypes.ids()).toEqual([]);
  });
});

describe("detectProjectType", () => {
  const cases: { name: string; entries: Record<string, IProjectTypeEntry>; type: string | null; skipped: string[] }[] = [
    { name: "none registered", entries: {}, type: null, skipped: [] },
    { name: "none matches", entries: { a: type(null) }, type: null, skipped: [] },
    { name: "lower priority runs first", entries: { folder: type("folder", 1000), git: type("git", 10) }, type: "git", skipped: [] },
    { name: "the first match wins, ties in registration order", entries: { a: type("git"), b: type("folder") }, type: "a", skipped: [] },
    { name: "a throwing type is skipped and reported", entries: { boom, ok: type("folder") }, type: "ok", skipped: ["boom"] },
    { name: "only throwing types: null", entries: { boom }, type: null, skipped: ["boom"] },
  ];
  test.each(cases)("$name", async ({ entries, type: expected, skipped }) => {
    kernel = await bootHarness({ plugins: [] });
    for (const [id, entry] of Object.entries(entries)) {
      kernel.root.projectTypes.register(id, entry, kernel.root);
    }
    const found = await detectProjectType(kernel.root.projectTypes, "/x");
    expect(found.match?.type ?? null).toBe(expected);
    expect(found.skipped.map((row) => row.type)).toEqual(skipped);
  });
});
