import { describe, expect, test } from "bun:test";

import {
  CONFIRMED_CAP, ExcludeReason, FileStatus, FindingCategory, FindingSeverity, FindingState, ItemState, confirmedBlock, duplicateOf, fingerprintOf, globToRegExp,
  normalisePath, parseFiled, parseHunks, reachedCap, renderReport, resolveLines, sameFinding, selectFile, snippetLines,
} from "@agent-harness/plugin-code-review";
import type { AnchorSide, DiffFile, SelectOptions } from "@agent-harness/plugin-code-review";

const file = (path: string, extra: Partial<DiffFile> = {}): DiffFile => ({ path, status: FileStatus.Modified, size: 100, ...extra });

describe("selectFile: the gate ladder", () => {
  const rows: readonly (readonly [string, DiffFile, SelectOptions, ExcludeReason | null])[] = [
    ["a source file", file("src/a.ts"), {}, null],
    ["a binary", file("src/a.ts", { binary: true }), {}, ExcludeReason.Binary],
    ["a key file", file("certs/server.pem"), {}, ExcludeReason.SecretPath],
    ["an env file", file("app/.env.local"), {}, ExcludeReason.SecretPath],
    ["an include never overrides a secret", file("app/.env"), { include: ["**"] }, ExcludeReason.SecretPath],
    ["a user exclude", file("src/gen/a.ts"), { exclude: ["src/gen/**"] }, ExcludeReason.UserExclude],
    ["an unknown extension", file("notes.xyz"), {}, ExcludeReason.UnsupportedExtension],
    ["an include admits an unknown extension", file("notes.xyz"), { include: ["*.xyz"] }, null],
    ["a named file with no extension", file("build/Makefile"), { include: ["build/**"] }, null],
    ["a vendored path", file("vendor/x/a.go"), {}, ExcludeReason.DefaultPath],
    ["a lock file", file("package-lock.json"), {}, ExcludeReason.DefaultPath],
    ["an include admits a vendored path", file("vendor/x/a.go"), { include: ["vendor/**"] }, null],
    ["a deleted file, even if included", file("src/a.ts", { status: FileStatus.Deleted }), { include: ["src/**"] }, ExcludeReason.Deleted],
    ["a diff over the limit", file("src/a.ts", { size: 5000 }), { maxDiffBytes: 1000 }, ExcludeReason.TooLarge],
    ["a backslash path is cleaned", file("src\\a.ts"), {}, null],
  ];
  test.each(rows)("%s", (_label, input, options, reason) => {
    const out = selectFile(input, options);
    expect(out.selected ? null : out.reason).toBe(reason);
  });

  test("globs: ** crosses folders, * does not", () => {
    expect(globToRegExp("src/**/a.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/**/a.ts").test("src/x/y/a.ts")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/x/a.ts")).toBe(false);
  });
});

const DIFF = ["diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts", "@@ -10,4 +10,5 @@ fn", " const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = 4;", " return a;"].join("\n");

describe("anchoring", () => {
  test("parseHunks numbers both sides", () => {
    expect(parseHunks(DIFF).map((l) => [l.type, l.oldLine, l.newLine])).toEqual([
      ["context", 10, 10], ["deleted", 11, 0], ["added", 0, 11], ["added", 0, 12], ["context", 12, 13],
    ]);
  });

  const rows: readonly (readonly [string, string, string | undefined, { start: number; end: number; side: AnchorSide } | null])[] = [
    ["one added line", "const c = 4;", undefined, { start: 12, end: 12, side: "new" }],
    ["a run across context and added", "const a = 1;\nconst b = 3;", undefined, { start: 10, end: 11, side: "new" }],
    ["spacing and blank lines are ignored", "  const b = 3;  \n\n   const c = 4;", undefined, { start: 11, end: 12, side: "new" }],
    ["a snippet copied with diff marks", "+const b = 3;\n+const c = 4;", undefined, { start: 11, end: 12, side: "new" }],
    ["a deleted line is on the old side", "const b = 2;", undefined, { start: 11, end: 11, side: "old" }],
    ["code outside the diff, found in the file", "export default 1;", "line1\nexport default 1;\n", { start: 2, end: 2, side: "file" }],
    ["code nowhere", "nothing like this", "a\nb", null],
    ["an empty snippet", "  \n", undefined, null],
    ["a run that is not consecutive", "const a = 1;\nreturn a;", undefined, null],
  ];
  test.each(rows)("%s", (_label, code, content, expected) => {
    expect(resolveLines(code, DIFF, content)).toEqual(expected);
  });

  test("snippetLines keeps a code line that starts with a dash", () => {
    expect(snippetLines("--flag")).toEqual(["--flag"]);
    expect(snippetLines("--flag", true)).toEqual(["-flag"]);
  });
});

describe("parseFiled and normalise", () => {
  test("a good finding is normalised", () => {
    const out = parseFiled({ path: "src\\a.ts", content: " bad ", existing_code: "x", category: "BUG", severity: "nonsense", start_line: 4 });
    expect(out).toEqual({ ok: true, finding: { path: "src/a.ts", content: "bad", existing_code: "x", category: FindingCategory.Bug, severity: FindingSeverity.Low, start_line: 4 } });
  });
  const bad: readonly (readonly [string, unknown, string])[] = [
    ["not an object", "x", "a finding is an object"],
    ["no path", { content: "c" }, "path is required"],
    ["no content", { path: "a.ts", content: "  " }, "content is required"],
  ];
  test.each(bad)("refuses %s", (_label, raw, error) => {
    expect(parseFiled(raw)).toEqual({ ok: false, error });
  });
  test("paths: dots, doubled slashes and a leading slash go", () => {
    expect(normalisePath("/a//./b/../c.ts")).toBe("a/c.ts");
  });
});

describe("dedupe", () => {
  const base: { path: string; category: FindingCategory; fingerprint: string; start_line: number; end_line: number } = {
    path: "a.ts", category: FindingCategory.Bug, fingerprint: "f1", start_line: 10, end_line: 12,
  };
  const rows: readonly (readonly [string, Partial<typeof base>, boolean])[] = [
    ["the same fingerprint", { start_line: 90, end_line: 91 }, true],
    ["overlapping lines, same category", { fingerprint: "f2", start_line: 12, end_line: 14 }, true],
    ["touching but not overlapping", { fingerprint: "f2", start_line: 13, end_line: 14 }, false],
    ["overlapping, another category", { fingerprint: "f2", category: FindingCategory.Style, start_line: 11, end_line: 11 }, false],
    ["another path", { path: "b.ts" }, false],
    ["file level never overlaps by lines", { fingerprint: "f2", start_line: 0, end_line: 0 }, false],
  ];
  test.each(rows)("%s", (_label, other, same) => {
    expect(sameFinding(base, { ...base, ...other })).toBe(same);
  });
  test("duplicateOf returns the first match or null", () => {
    expect(duplicateOf(base, [{ ...base, path: "z.ts" }, { ...base, fingerprint: "f9", start_line: 11 }])?.start_line).toBe(11);
    expect(duplicateOf(base, [])).toBeNull();
  });
  test("a fingerprint ignores spacing and case of the quoted code", () => {
    const a = fingerprintOf("a.ts", FindingCategory.Bug, "  Foo(1);\n", "x");
    expect(a).toBe(fingerprintOf("a.ts", FindingCategory.Bug, "foo(1);", "y"));
    expect(a).not.toBe(fingerprintOf("a.ts", FindingCategory.Style, "foo(1);", "y"));
  });
});

describe("confirmed block and report", () => {
  const entry = (i: number) => ({ path: "a.ts", start_line: i, end_line: i, severity: "high", category: "bug", content: "c".repeat(400), existing_code: "x".repeat(300) });
  test("empty gives nothing; entries are cut; the cap holds", () => {
    expect(confirmedBlock([])).toBe("");
    const block = confirmedBlock(Array.from({ length: CONFIRMED_CAP + 5 }, (_, i) => entry(i + 1)));
    expect(block.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(CONFIRMED_CAP);
    expect(block).toContain("Do not repeat them.");
    expect(block).toContain("c".repeat(300) + "…[100 more characters not shown]");
    expect(reachedCap(CONFIRMED_CAP)).toBe(true);
    expect(reachedCap(CONFIRMED_CAP - 1)).toBe(false);
  });

  test("the report orders by severity, puts file-level findings apart and counts set-aside ones", () => {
    const f = (path: string, line: number, severity: string, state: FindingState) => ({ path, start_line: line, end_line: line, severity, category: "bug", state, content: `${severity} at ${path}` });
    const report = renderReport({
      title: "PR 7",
      state: "partial",
      items: [
        { path: "a.ts", state: ItemState.Completed },
        { path: "b.ts", state: ItemState.Failed, failure_class: "timeout" },
        { path: "c.png", state: ItemState.Excluded },
      ],
      findings: [f("a.ts", 5, "low", FindingState.Pending), f("a.ts", 9, "critical", FindingState.Confirmed), f("a.ts", 0, "high", FindingState.Pending), f("a.ts", 1, "high", FindingState.Dismissed)],
    });
    expect(report).toContain("Coverage: 1 of 2 files reviewed, 1 failed, 1 excluded.");
    expect(report).toContain("Failed files: b.ts (timeout)");
    expect(report.indexOf("critical")).toBeLessThan(report.indexOf("**low**"));
    expect(report.indexOf("### File level")).toBeGreaterThan(report.indexOf("**low**"));
    expect(report).toContain("1 finding set aside");
  });
});
