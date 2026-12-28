import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { describe, expect, test } from "bun:test";

import { FULL_STEP_ID, changedPaths, goldenIdsForPaths, loadPathMap, selectFromDiff } from "../../scripts/golden/DiffSelect";
import type { PathMap } from "../../scripts/golden/DiffSelect";
import { STATIC_COMMANDS, classifyGoldenFile, discoverGolden } from "../../scripts/golden/Steps";

const real = loadPathMap();
const golden = discoverGolden(process.cwd()).golden.map(classifyGoldenFile);
const known = [...new Set([...golden.flatMap((g) => g.ids), ...STATIC_COMMANDS.map((c) => c.id), "G00-golden", "G51"])];

const small: PathMap = {
  fallback: ["F1"],
  rules: [
    { pattern: "docs/**", ids: [] },
    { pattern: "src/a/**", ids: ["B", "A"] },
    { pattern: "src/**", ids: ["C"] },
  ],
};

describe("goldenIdsForPaths", () => {
  const rows: [string, string[], string[], string[], string][] = [
    ["first matching rule wins", ["src/a/x.ts"], ["A", "B"], [], "mapped"],
    ["paths are united, sorted and de-duplicated", ["src/a/x.ts", "src/a/y.ts", "src/z.ts"], ["A", "B", "C"], [], "mapped"],
    ["docs only selects none", ["docs/a.md"], [], [], "none"],
    ["an unmapped path adds the fallback", ["src/z.ts", "root.cfg"], ["C", "F1"], ["root.cfg"], "fallback"],
    ["no changed path", [], [], [], "empty"],
    ["windows separators", ["src\\a\\x.ts"], ["A", "B"], [], "mapped"],
  ];
  test.each(rows)("%s", (_name, paths, ids, unmapped, reason) => {
    expect(goldenIdsForPaths(paths, small)).toMatchObject({ ids, unmapped, reason, capped: false });
  });

  test("a selection that would cover every known id returns the fallback", () => {
    const result = goldenIdsForPaths(["src/a/x.ts", "root.cfg"], small, ["A", "B", "F1"]);
    expect(result).toMatchObject({ ids: ["F1"], reason: "capped", capped: true });
  });

  test("unknown ids are dropped and the full step is never selected", () => {
    const map: PathMap = { fallback: ["F1"], rules: [{ pattern: "**", ids: ["A", "ghost", FULL_STEP_ID] }] };
    expect(goldenIdsForPaths(["x.ts"], map, ["A", "F1", "Z"]).ids).toEqual(["A"]);
  });
});

describe("the real path map", () => {
  const rows: [string, string[], string[]][] = [
    ["candidate tools", ["packages/agent/src/tools/Candidates.ts"], ["G64"]],
    ["the stress budgets", ["scripts/stress/Budgets.ts"], ["G68"]],
    ["the storage package", ["packages/storage/src/Db.ts"], ["G68", "G65"]],
    ["the desktop app", [`apps/${HARNESS_NAME}-app/src/App.tsx`], ["G00-app", "G50", "G51"]],
    ["the protected runner itself", ["scripts/Golden.ts"], ["G00-golden", "G00-guards"]],
    ["documentation", ["docs/GOLDEN.md", "CHANGELOG.md"], []],
  ];
  test.each(rows)("%s", (_name, paths, ids) => {
    expect(goldenIdsForPaths(paths, real, known).ids).toEqual(ids.length === 0 ? [] : expect.arrayContaining(ids));
  });

  test("a path nothing maps uses the fixed fallback, never the full suite", () => {
    const result = goldenIdsForPaths(["package.json"], real, known);
    expect(result.unmapped).toEqual(["package.json"]);
    expect(result.ids).toEqual([...real.fallback].sort());
  });

  test("a diff touching every area is capped below the full set", () => {
    const everything = real.rules.map((r) => r.pattern.replace("**", "x.ts").replace("*", "x"));
    const result = goldenIdsForPaths(everything, real, known);
    expect(result.ids.length).toBeLessThan(known.length);
    expect(result.ids).not.toContain(FULL_STEP_ID);
  });

  test("every mapped id exists (the map cannot rot)", () => {
    const mapped = [...real.fallback, ...real.rules.flatMap((r) => r.ids)];
    expect(mapped.filter((id) => !known.includes(id))).toEqual([]);
    expect(mapped).not.toContain(FULL_STEP_ID);
  });
});

describe("changedPaths and selectFromDiff", () => {
  test("asks git for the three-dot diff and cleans the lines", async () => {
    const calls: string[][] = [];
    const paths = await changedPaths("main", async (args) => {
      calls.push(args);
      return "b.ts\r\na.ts\n\na.ts\n";
    });
    expect(calls).toEqual([["diff", "--name-only", "main...HEAD"]]);
    expect(paths).toEqual(["a.ts", "b.ts"]);
  });

  test("a base that looks like a flag is refused", async () => {
    await expect(changedPaths("--output=x", async () => "")).rejects.toThrow("git ref");
  });

  test("selects from the injected diff", async () => {
    const picked = await selectFromDiff("main", async () => "packages/agent/src/tools/Candidates.ts\n", real, known);
    expect(picked.ids).toEqual(["G64"]);
    expect(picked.paths).toEqual(["packages/agent/src/tools/Candidates.ts"]);
  });
});

const PLUGIN_IDS = [
  "clock", "capability-sample",
  "tools", "script-tools", "code-graph", "code-review", "commands", "extractors", "issue-gate", "mcp", "skills",
  "providers", "models", "harnesses",
  "data", "notes-data", "storage", "auth", "secrets",
  "agent", "agents", "projects", "prompts", "seams", "trace",
  "browser-tools", "computer-tools", "computer-use-dictation", "dictation",
  "ui", "marketplace", "council", "task-board",
] as const;

const RELOCATIONS: [from: string, to: string][] = [
  [`apps/${HARNESS_NAME}-client-sdk`, `sdks/${HARNESS_NAME}-client-sdk`],
  ["packages/plugin-sdk", `sdks/${HARNESS_NAME}-plugin-sdk`],
  ["packages/ui-sdk", `sdks/${HARNESS_NAME}-ui-sdk`],
  ["packages/plugin-lint", "tooling/plugin-lint"],
  ...PLUGIN_IDS.map((id): [string, string] => [`packages/plugin-${id}`, `plugins/${id}`]),
];

const MOVED_RULES: [oldPath: string, newPath: string, ids: string[]][] = [
  ["packages/plugin-providers/src/StressBudget.ts", "plugins/providers/src/StressBudget.ts", ["G68"]],
  ["packages/plugin-storage/src/Db.ts", "plugins/storage/src/Db.ts", ["G00-bdd", "G00-unit"]],
  ["packages/plugin-data/src/Db.ts", "plugins/data/src/Db.ts", ["G00-bdd", "G00-unit"]],
  ["packages/plugin-council/src/index.ts", "plugins/council/src/index.ts", ["G66"]],
  ["packages/plugin-mcp/src/index.ts", "plugins/mcp/src/index.ts", ["G30"]],
  ["packages/plugin-skills/src/index.ts", "plugins/skills/src/index.ts", ["G30"]],
  ["packages/plugin-projects/src/index.ts", "plugins/projects/src/index.ts", ["G60a", "G60b", "G60c", "G62", "G63"]],
  ["packages/plugin-extractors/src/index.ts", "plugins/extractors/src/index.ts", ["G12", "G13"]],
  ["packages/plugin-agents/src/index.ts", "plugins/agents/src/index.ts", ["G20", "G20b", "G63"]],
  ["packages/plugin-tools/src/index.ts", "plugins/tools/src/index.ts", ["G10", "G26", "G64", "G65"]],
  ["packages/plugin-script-tools/src/index.ts", "plugins/script-tools/src/index.ts", ["G00-unit", "G50"]],
  ["packages/plugin-issue-gate/src/index.ts", "plugins/issue-gate/src/index.ts", ["G00-unit", "G62"]],
  ["packages/ui-sdk/src/index.tsx", `sdks/${HARNESS_NAME}-ui-sdk/src/index.tsx`, ["G00-app", "G00-typecheck"]],
  ["packages/plugin-ui/src/index.tsx", "plugins/ui/src/index.tsx", ["G00-app", "G00-typecheck"]],
  [`apps/${HARNESS_NAME}-client-sdk/src/index.ts`, `sdks/${HARNESS_NAME}-client-sdk/src/index.ts`, ["G00-typecheck", "G41"]],
];

describe("the planned workspace relocations", () => {
  test.each(RELOCATIONS)("%s -> %s selects the same ids and reason", (from, to) => {
    const oldPath = `${from}/src/index.ts`;
    const newPath = `${to}/src/index.ts`;
    const before = goldenIdsForPaths([oldPath], real, known);
    const after = goldenIdsForPaths([newPath], real, known);
    expect({ ids: after.ids, reason: after.reason, capped: after.capped }).toEqual({ ids: before.ids, reason: before.reason, capped: before.capped });
    expect(after.unmapped).toEqual(before.unmapped.map((path) => path.replace(from, to)));
  });

  test("an unmapped relocated path still falls back to the fixed selection", () => {
    const unmapped = [
      ["packages/plugin-sdk", `sdks/${HARNESS_NAME}-plugin-sdk`],
      ["packages/plugin-lint", "tooling/plugin-lint"],
      ["packages/plugin-clock", "plugins/clock"],
      ["packages/plugin-providers", "plugins/providers"],
    ] as const;
    for (const [from, to] of unmapped) {
      const before = goldenIdsForPaths([`${from}/src/index.ts`], real, known);
      const after = goldenIdsForPaths([`${to}/src/index.ts`], real, known);
      expect(before.reason).toBe("fallback");
      expect(after.reason).toBe("fallback");
      expect(after.ids).toEqual([...real.fallback].sort());
      expect(after.ids).toEqual(before.ids);
    }
  });

  test.each(MOVED_RULES)("%s -> %s keeps its mapping", (oldPath, newPath, ids) => {
    const before = goldenIdsForPaths([oldPath], real, known);
    const after = goldenIdsForPaths([newPath], real, known);
    expect(before.ids).toEqual(ids);
    expect(after).toEqual(before);
  });
});
