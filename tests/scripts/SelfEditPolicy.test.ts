import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { PolicyError, PolicyDecision, effectiveProtected, evaluate, loadPolicy, parsePolicy } from "../../scripts/selfedit/Policy";
import type { SelfEditPolicy } from "../../scripts/selfedit/Policy";
import type { ProofBundle } from "../../scripts/selfedit/Proof";

const YAML = (over = "") => `max_usd: 5\nauto_approve:\n  enabled: true\n  max_files: 5\n  max_insertions: 100\n  allowed_paths: [docs/, tests/]\n${over}`;

describe("the policy loader", () => {
  test.each([
    ["a valid file", YAML(), null],
    ["extra protected entries", YAML("protected_paths: [Extra/Dir/]\n"), null],
    ["an unknown top key", YAML("nope: 1\n"), "unknown key \"nope\""],
    ["an unknown rule key", YAML().replace("max_files", "max_file"), "unknown key \"max_file\""],
    ["a negative cap", YAML().replace("max_usd: 5", "max_usd: -1"), "max_usd must not be negative"],
    ["a wrong type", YAML().replace("max_files: 5", "max_files: many"), "auto_approve.max_files must be a number"],
    ["a missing cost cap", YAML().replace("max_usd: 5\n", ""), "max_usd must be a number"],
    ["a bad list", YAML().replace("[docs/, tests/]", "docs/"), "allowed_paths must be a list"],
    ["not a mapping", "- a\n- b\n", "must be a mapping"],
  ])("%s", (_name, text, error) => {
    if (error === null) expect(parsePolicy(text).maxUsd).toBe(5);
    else expect(() => parsePolicy(text)).toThrow(error);
  });

  test("the reader is injected and the error names the file", () => {
    expect(loadPolicy("x.yaml", () => YAML()).autoApprove.allowedPaths).toEqual(["docs/", "tests/"]);
    expect(() => loadPolicy("x.yaml", () => "max_usd: [")).toThrow(PolicyError);
  });

  test("the shipped file parses and is never weaker than the hook list", () => {
    const policy = loadPolicy();
    expect(effectiveProtected(policy)).toContain("config/self-edit.policy.yaml");
    expect(effectiveProtected(parsePolicy(YAML("protected_paths: [extra/]\n")))).toContain("extra/");
  });
});

const policy: SelfEditPolicy = { protectedPaths: ["extra/"], maxUsd: 5, autoApprove: { enabled: true, maxFiles: 3, maxInsertions: 50, allowedPaths: ["docs/", "tests/"] } };

test.each([...new Glob('scripts/selfedit/Supervisor*.ts').scanSync('.'),
  ...['supervisor.rs', 'managed_engine.rs', 'lib.rs', 'desktop_bootstrap.rs', 'managed_desktop.rs', 'reviewed_artifact.rs', 'browser_parent.rs', 'desktop_scope.rs', 'native_fixture.rs', 'native_fixture_evidence.rs', 'acceptance_credential.rs', 'browser/automation.rs'].map(name => `apps/${HARNESS_NAME}-app/src-tauri/src/${name}`),
  ...['native/Managed.ts', 'connection/Managed.ts', 'sidecar/Managed.ts'].map(name => `apps/${HARNESS_NAME}-app/src/${name}`),
  `apps/${HARNESS_NAME}-app/src-tauri/capabilities/default.json`,
  `apps/${HARNESS_NAME}-app/src-tauri/src/desktop_installation.rs`,
  `apps/${HARNESS_NAME}-app/src-tauri/src/normal_provider.rs`,
  'scripts/selfedit/ManagedDesktopOuter.rs',
  `apps/${HARNESS_NAME}-app/scripts/RunManagedDesktop.ts`,
  ...['PrepareManagedDesktop.ts', 'BuildManagedDesktop.ts'].map(name => `apps/${HARNESS_NAME}-app/scripts/${name}`),
  ...['build.rs', 'tauri.windows.conf.json'].map(name => `apps/${HARNESS_NAME}-app/src-tauri/${name}`),
  ...['DeploymentAdmission.ts', 'DeploymentControl.ts', 'Serve.ts', 'Server.ts', 'native/BrowserCustody.ts'].map(name => `apps/${HARNESS_NAME}-api/src/${name}`),
])('automatic promotion cannot replace supervisor owner %s', (path) => {
  const result = evaluate({ ...policy, autoApprove: { ...policy.autoApprove, allowedPaths: ['scripts/', 'apps/'] } }, bundle({}, { paths: [path] }));
  expect(result.decision).toBe(PolicyDecision.NeedsUser);
  expect(result.reasons.some(reason => reason.startsWith('protected files touched:'))).toBe(true);
});

function bundle(over: Partial<ProofBundle> = {}, diff: Partial<ProofBundle["diffStat"]> = {}): ProofBundle {
  return {
    sha: "a", base: "main", worktree: "/w", createdAt: "t",
    gates: [{ id: "G1", status: "PASS", seconds: 1 }],
    golden: { reportMd: null, status: "PASS" },
    webview2: null,
    candidateLog: { errorCount: 0, warnCount: 0, lines: [], problems: [] },
    costUsd: 1,
    diffStat: { files: 2, insertions: 10, deletions: 0, paths: ["docs/a.md", "tests/b.test.ts"], ...diff },
    protectedTouched: [],
    approval: null,
    ...over,
  };
}

describe("evaluate", () => {
  test.each([
    ["0.300000000000000001", 0.3, PolicyDecision.NeedsUser],
    ["0.3", 0.3, PolicyDecision.AutoApprove],
    ["9007199254740993", 9007199254740992, PolicyDecision.NeedsUser],
    ["0.000000100000000001", 1e-7, PolicyDecision.NeedsUser],
    ["0.0000001", 1e-7, PolicyDecision.AutoApprove],
    ["1000000000000000000000", 1e21, PolicyDecision.AutoApprove],
    ["invalid", 5, PolicyDecision.NeedsUser],
    [Number.NaN, 5, PolicyDecision.NeedsUser],
    [Number.POSITIVE_INFINITY, 5, PolicyDecision.NeedsUser],
    [-1, 5, PolicyDecision.NeedsUser],
  ] as const)("exact cost %s against cap %s", (costUsd, maxUsd, decision) => {
    expect(evaluate({ ...policy, maxUsd }, bundle({ costUsd })).decision).toBe(decision);
  });
  test.each([
    ["a small docs and tests change", bundle(), PolicyDecision.AutoApprove, ""],
    ["a protected file in the diff", bundle({}, { paths: ["docs/a.md", "tests/guards/x.ts"] }), PolicyDecision.NeedsUser, "protected files touched"],
    ["the policy file itself", bundle({}, { paths: ["config/self-edit.policy.yaml"] }), PolicyDecision.NeedsUser, "protected files touched"],
    ["an extra protected entry of the policy", bundle({}, { paths: ["extra/a.ts"] }), PolicyDecision.NeedsUser, "protected files touched"],
    ["a protected file listed by the proof", bundle({ protectedTouched: ["x"] }), PolicyDecision.NeedsUser, "protected files touched"],
    ["a failed gate", bundle({ gates: [{ id: "G1", status: "FAIL", seconds: 1 }] }), PolicyDecision.NeedsUser, "proof is not ok"],
    ["a cost over the cap", bundle({ costUsd: 6 }), PolicyDecision.NeedsUser, "over the cap"],
    ["too many files", bundle({}, { files: 4 }), PolicyDecision.NeedsUser, "files changed"],
    ["too many insertions", bundle({}, { insertions: 51 }), PolicyDecision.NeedsUser, "insertions"],
    ["a path outside the allowed folders", bundle({}, { paths: ["packages/core/src/a.ts"] }), PolicyDecision.NeedsUser, "outside the allowed folders"],
  ])("%s", (_name, proof, decision, reason) => {
    const result = evaluate(policy, proof);
    expect(result.decision).toBe(decision);
    if (reason !== "") expect(result.reasons.join("\n")).toContain(reason);
  });

  test("auto approval switched off always needs the user", () => {
    expect(evaluate({ ...policy, autoApprove: { ...policy.autoApprove, enabled: false } }, bundle()).decision).toBe(PolicyDecision.NeedsUser);
  });
});
