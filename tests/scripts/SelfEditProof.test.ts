import { describe, expect, test } from "bun:test";

import { parseProofArgs, runProof } from "../../scripts/SelfEditProof";
import type { ProofRunner } from "../../scripts/SelfEditProof";
import { REPORT_JSON, REPORT_MD } from "../../scripts/golden/Report";
import { buildProof, parseDiffStat, parseProof, proofOk, renderProofMarkdown } from "../../scripts/selfedit/Proof";
import type { ProofBundle, ProofInputs } from "../../scripts/selfedit/Proof";

const STAT = [" config/self-edit.policy.yaml | 4 ++--", " src/a.ts | 10 +++++-----", " 2 files changed, 7 insertions(+), 7 deletions(-)"].join("\n");

const step = (id: string, status: string) => ({ id, tier: "fast", lane: "offline", command: "x", status, reason: undefined, startedAt: 0, endedAt: 1, seconds: 1, tests: {}, logPath: "" });
const report = (statuses: string[]) =>
  ({
    meta: { usdPerModel: { haiku: 0.25, other: 0.5 } },
    steps: statuses.map((s, i) => step(`G0${i}`, s)),
    tierStatus: { fast: statuses.every((s) => s === "PASS") ? "PASS" : "FAIL", live: "NOT RUN", app: "NOT RUN" },
  }) as never;

function inputs(over: Partial<ProofInputs> = {}): ProofInputs {
  return { sha: "abc123", base: "main", worktree: "/w", createdAt: "2026-01-01T00:00:00.000Z", report: report(["PASS", "PASS"]), reportMd: "# report", logLines: ["api: listening"], diffStatText: STAT, ...over };
}

describe("buildProof", () => {
  test("cost, protected files and the diff come from the inputs", () => {
    const bundle = buildProof(inputs());
    expect([bundle.costUsd, bundle.protectedTouched, bundle.diffStat.files, bundle.diffStat.insertions]).toEqual([0.75, ["config/self-edit.policy.yaml"], 2, 7]);
  });

  test("a json round-trip keeps the bundle", () => {
    const bundle = buildProof(inputs());
    expect(parseProof(JSON.stringify(bundle))).toEqual(bundle);
  });

  test.each([["not json", "{"], ["a missing field", JSON.stringify({ sha: "a" })]])("parseProof refuses %s", (_name, text) => {
    expect(parseProof(text)).toBeUndefined();
  });
});

describe("proofOk", () => {
  const bad = { findings: [{ session: "s", turn: "t", rule: "r", message: "m" }], warnings: [], ok: false };
  test.each([
    ["all pass and clean", inputs(), true],
    ["a failed gate", inputs({ report: report(["PASS", "FAIL"]) }), false],
    ["an error line", inputs({ logLines: ["api: error boom"] }), false],
    ["a journal problem", inputs({ journal: bad }), false],
    ["no report", inputs({ report: null }), false],
    ["protected files do not fail it", inputs({ diffStatText: " scripts/Golden.ts | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)" }), true],
  ])("%s", (_name, given, ok) => {
    expect(proofOk(buildProof(given))).toBe(ok);
  });
});

describe("renderProofMarkdown", () => {
  test("shows the sha, the cost, the error count and the protected list", () => {
    const md = renderProofMarkdown(buildProof(inputs({ logLines: ["api: error boom"] })));
    for (const text of ["abc123", "$0.7500", "1 error(s)", "- config/self-edit.policy.yaml", "needs the user"]) expect(md).toContain(text);
  });
});

describe("parseDiffStat", () => {
  test("a stat without a summary counts the paths", () => {
    expect(parseDiffStat(" a.ts | 1 +\n").files).toBe(1);
  });
});

describe("runProof", () => {
  const files = new Map<string, string>([
    ["g/" + REPORT_JSON, JSON.stringify({ report: report(["PASS"]) })],
    ["g/" + REPORT_MD, "# md"],
    ["cand.log", "api: listening\n"],
  ]);
  const written = new Map<string, string>();
  const runner: ProofRunner = {
    cwd: "/w",
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    git: (args) => (args[0] === "rev-parse" ? "deadbeef\n" : STAT),
    read: (p) => files.get(p) ?? null,
    write: (p, t) => void written.set(p, t),
    mkdir: () => undefined,
  };

  test("writes proof.json and proof.md from the report dir, the log and the diff", () => {
    const parsed = parseProofArgs(["--report=g", "--log=cand.log", "--out=o"]);
    if (!parsed.ok) throw new Error(parsed.error);
    const { files: out } = runProof(parsed.args, runner);
    expect(out).toEqual(["o/proof.json", "o/proof.md"]);
    const bundle = parseProof(written.get("o/proof.json") ?? "") as ProofBundle;
    expect([bundle.sha, bundle.golden.reportMd, proofOk(bundle)]).toEqual(["deadbeef", "# md", true]);
  });

  test("a missing --log is refused", () => {
    expect(parseProofArgs([]).ok).toBe(false);
  });
});
