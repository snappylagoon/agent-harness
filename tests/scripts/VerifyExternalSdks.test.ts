import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import {
  createExternalSdkStage,
  settleExternalSdkStage,
  resolutionSpecifiers,
  type ExternalSdkReport,
  EXTERNAL_SDK_KINDS,
  EXTERNAL_SDK_NAMES,
  inspectReleaseOutput,
  isRuntimeBuiltinResolution,
  forbiddenResolutionProblems,
  publicResolutionProblems,
  parseVerifyArgs,
  SUPPLIED_COMBINED_RELEASE,
  verifyExternalSdks,
  versionSatisfies,
  type ExternalSdkKind,
} from "../../scripts/VerifyExternalSdks";

const REPO = resolve(import.meta.dir, "../..");
const WORK_ROOT = join(REPO, "work");
const SCOPE = `@${HARNESS_NAME}/`;
const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Create every synthetic fixture under the ignored work/ folder inside this worktree. */
function tempDir(prefix: string): string {
  mkdirSync(WORK_ROOT, { recursive: true });
  const root = mkdtempSync(join(WORK_ROOT, prefix));
  tempRoots.push(root);
  return root;
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function integrityOf(files: Record<string, { sha256: string; size: number }>): string {
  const listing = Object.keys(files)
    .sort()
    .map((file) => `${files[file]!.sha256}  ${file}\n`)
    .join("");
  return `sha256:${sha256(listing)}`;
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function packageManifest(kind: ExternalSdkKind, patch: Record<string, unknown> = {}): Record<string, unknown> {
  const dependencies = kind === "client-sdk" ? { zod: "^4.6.7" } : kind === "plugin-sdk" ? { "@types/react": "19.3.3" } : { "@types/react": "19.3.3", typescript: "^7.0.2" };
  const peerDependencies = kind === "plugin-sdk" ? { "@deepseek-ai/cordis": "^4.1.0", zod: "^4.6.7", "@modelcontextprotocol/sdk": "^1.32.2" } : kind === "ui-sdk" ? { react: "^19.3.1" } : {};
  return {
    name: EXTERNAL_SDK_NAMES[kind],
    version: "0.1.0",
    type: "module",
    exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
    dependencies,
    ...(Object.keys(peerDependencies).length === 0 ? {} : { peerDependencies }),
    ...patch,
  };
}

function refreshManifestFile(manifestFile: string, packageDir: string, kind: ExternalSdkKind): void {
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as {
    sdks: Record<string, { integrity: string; files: Record<string, { sha256: string; size: number }> }>;
  };
  const sdk = manifest.sdks[kind]!;
  for (const file of Object.keys(sdk.files)) {
    const bytes = readFileSync(join(packageDir, file));
    sdk.files[file] = { sha256: sha256(bytes), size: bytes.length };
  }
  sdk.integrity = integrityOf(sdk.files);
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
}

function makeRelease(): { readonly root: string; readonly manifestFile: string } {
  const root = tempDir("verify-external-sdks-fixture-");
  const manifestFile = join(root, "manifests", "compatibility.json");
  const sdks: Record<string, unknown> = {};
  for (const kind of EXTERNAL_SDK_KINDS) {
    const packageDir = join(root, "sdks", kind);
    mkdirSync(packageDir, { recursive: true });
    const pkg = packageManifest(kind);
    writeJson(join(packageDir, "package.json"), pkg);
    writeFileSync(join(packageDir, "index.js"), `export const sdk = ${JSON.stringify(kind)};\n`);
    writeFileSync(join(packageDir, "index.d.ts"), "export declare const sdk: string;\n");
    const files: Record<string, { sha256: string; size: number }> = {};
    for (const file of ["package.json", "index.js", "index.d.ts"]) {
      const bytes = readFileSync(join(packageDir, file));
      files[file] = { sha256: sha256(bytes), size: bytes.length };
    }
    const peerDependencies = (pkg["peerDependencies"] ?? {}) as Record<string, string>;
    sdks[kind] = {
      name: EXTERNAL_SDK_NAMES[kind],
      version: "0.1.0",
      path: `sdks/${kind}`,
      exports: pkg["exports"],
      dependencies: pkg["dependencies"],
      peerDependencies,
      compatibility: {
        host: {
          name: HARNESS_NAME,
          version: "0.1.0",
          ...(kind === "client-sdk" ? { protocol: { current: 1, min: 1, max: 1 } } : {}),
          ...(kind === "ui-sdk" ? { uiContract: 9 } : {}),
        },
        peers: peerDependencies,
      },
      integrity: integrityOf(files),
      files,
    };
  }
  writeJson(manifestFile, {
    schemaVersion: 1,
    name: HARNESS_NAME,
    version: "0.1.0",
    generatedBy: "scripts/SdkRelease.ts",
    host: { name: HARNESS_NAME, version: "0.1.0", protocol: { current: 1, min: 1, max: 1 }, uiContract: 9 },
    sdks,
  });
  return { root, manifestFile };
}

describe("external SDK release output inspection", () => {
  test("accepts a complete portable output with matching manifest SHA-256 entries", () => {
    const { root } = makeRelease();
    const inspection = inspectReleaseOutput(root);
    expect(inspection.ok, inspection.failures.join("\n")).toBe(true);
    expect(inspection.failures).toEqual([]);
    expect(inspection.sha.map((entry) => entry.kind)).toEqual([...EXTERNAL_SDK_KINDS]);
    for (const entry of inspection.sha) {
      expect(entry.files).toBe(3);
      expect(entry.verified).toBe(3);
      expect(entry.mismatched).toEqual([]);
      expect(entry.missingOnDisk).toEqual([]);
      expect(entry.extraOnDisk).toEqual([]);
      expect(entry.integrityOk).toBe(true);
    }
  });

  test("reports a changed file hash and size as a SHA gap", () => {
    const { root } = makeRelease();
    writeFileSync(join(root, "sdks", "client-sdk", "index.js"), "export const sdk = 'tampered';\n");
    const inspection = inspectReleaseOutput(root);
    expect(inspection.ok).toBe(false);
    const client = inspection.sha.find((entry) => entry.kind === "client-sdk")!;
    expect(client.mismatched).toEqual(["index.js (sha256/size mismatch)"]);
    expect(client.verified).toBe(2);
    expect(inspection.failures.some((line) => line.includes("sha:client-sdk:files"))).toBe(true);
  });

  test("reports missing and extra release artifacts", () => {
    const { root } = makeRelease();
    unlinkSync(join(root, "sdks", "plugin-sdk", "index.d.ts"));
    writeFileSync(join(root, "sdks", "ui-sdk", "extra.js"), "export const extra = true;\n");
    const inspection = inspectReleaseOutput(root);
    expect(inspection.ok).toBe(false);
    const plugin = inspection.sha.find((entry) => entry.kind === "plugin-sdk")!;
    const ui = inspection.sha.find((entry) => entry.kind === "ui-sdk")!;
    expect(plugin.missingOnDisk).toEqual(["index.d.ts"]);
    expect(ui.extraOnDisk).toEqual(["extra.js"]);
    expect(inspection.failures.some((line) => line.includes("files:plugin-sdk"))).toBe(true);
    expect(inspection.failures.some((line) => line.includes("files:ui-sdk"))).toBe(true);
  });

  test("rejects workspace ranges, source conditions and missing export targets", () => {
    const legacy = makeRelease();
    const legacyPackage = join(legacy.root, "sdks", "client-sdk", "package.json");
    writeJson(legacyPackage, packageManifest("client-sdk", { dependencies: { zod: "workspace:*" } }));
    refreshManifestFile(legacy.manifestFile, join(legacy.root, "sdks", "client-sdk"), "client-sdk");
    const workspaceInspection = inspectReleaseOutput(legacy.root);
    expect(workspaceInspection.ok).toBe(false);
    expect(workspaceInspection.failures.some((line) => line.includes("workspace:*"))).toBe(true);

    const sourceCondition = makeRelease();
    const sourcePkg = join(sourceCondition.root, "sdks", "ui-sdk", "package.json");
    writeJson(sourcePkg, packageManifest("ui-sdk", { exports: { ".": { repo: "./index.js", types: "./index.d.ts", default: "./index.js" } } }));
    refreshManifestFile(sourceCondition.manifestFile, join(sourceCondition.root, "sdks", "ui-sdk"), "ui-sdk");
    const conditionInspection = inspectReleaseOutput(sourceCondition.root);
    expect(conditionInspection.ok).toBe(false);
    expect(conditionInspection.failures.some((line) => line.includes('source-only "repo" condition'))).toBe(true);

    const missingTarget = makeRelease();
    const targetPkg = join(missingTarget.root, "sdks", "plugin-sdk", "package.json");
    writeJson(targetPkg, packageManifest("plugin-sdk", { exports: { ".": { types: "./missing.d.ts", default: "./missing.js" } } }));
    refreshManifestFile(missingTarget.manifestFile, join(missingTarget.root, "sdks", "plugin-sdk"), "plugin-sdk");
    const targetInspection = inspectReleaseOutput(missingTarget.root);
    expect(targetInspection.ok).toBe(false);
    expect(targetInspection.failures.some((line) => line.includes('target ./missing.js is missing'))).toBe(true);
  });

  test("rejects a browser-unsafe client bundle and an undeclared workspace import even with fresh hashes", () => {
    const { root, manifestFile } = makeRelease();
    const packageDir = join(root, "sdks", "client-sdk");
    writeFileSync(join(packageDir, "index.js"), `import { x } from "${SCOPE}protocol";\nexport const sdk = "bun: " + (typeof Bun !== "undefined");\n`);
    refreshManifestFile(manifestFile, packageDir, "client-sdk");
    const inspection = inspectReleaseOutput(root);
    expect(inspection.ok).toBe(false);
    expect(inspection.failures.some((line) => line.includes("content:client-sdk"))).toBe(true);
    expect(inspection.failures.some((line) => line.includes(`undeclared module specifier ${SCOPE}protocol`))).toBe(true);
  });

  test("rejects a manifest host contract that does not match the package entry", () => {
    const { root } = makeRelease();
    const manifestFile = join(root, "manifests", "compatibility.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as { host: { name: string }; sdks: Record<string, unknown> };
    manifest.host.name = "other-host";
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    const inspection = inspectReleaseOutput(root);
    expect(inspection.ok).toBe(false);
    expect(inspection.failures.some((line) => line.includes("compat:client-sdk"))).toBe(true);
  });

  test("rejects an export target that escapes the SDK folder", () => {
    const { root, manifestFile } = makeRelease();
    const packageDir = join(root, "sdks", "ui-sdk");
    writeFileSync(join(root, "sdks", "outside.js"), "export const outside = true;\n");
    writeJson(join(packageDir, "package.json"), packageManifest("ui-sdk", { exports: { ".": { types: "./index.d.ts", default: "./../outside.js" } } }));
    refreshManifestFile(manifestFile, packageDir, "ui-sdk");
    const inspection = inspectReleaseOutput(root);
    expect(inspection.ok).toBe(false);
    expect(inspection.failures.some((line) => line.includes("escapes the release folder"))).toBe(true);
  });
});

describe("published range checks", () => {
  test.each([
    ["4.6.7", "^4.6.7", true],
    ["4.6.7", "^4.0", true],
    ["5.3.0", ">= 4.11", true],
    ["1.0.2", "1", true],
    ["2.1.2", ">= 2.1.2 < 3.0.0", true],
    ["1.0.5", "^2.0.0", false],
    ["6.0.0", "^4.6.7 || ^6.0.0", true],
    ["19.3.2", "19.3.3", false],
    ["not-a-version", "^1.0.0", false],
  ] as const)("version %s satisfies %s = %s", (version, range, expected) => {
    expect(versionSatisfies(version, range)).toBe(expected);
  });
});

describe("arguments", () => {
  test.each([
    [[], { keepStage: false }],
    [["--out", "work/out"], { out: "work/out", keepStage: false }],
    [["--out", "work/out", "--keep-stage"], { out: "work/out", keepStage: true }],
    [["--keep-stage"], { keepStage: true }],
    [["--evidence", "work/sdk-evidence"], { keepStage: false, evidence: "work/sdk-evidence" }],
  ] as [string[], { out?: string; keepStage: boolean; evidence?: string }][])("parseVerifyArgs %j", (argv, expected) => {
    expect(parseVerifyArgs(argv)).toEqual(expected);
  });

  test.each([[["--out"]], [["--out", ""]], [["--out", "--keep-stage"]], [["--nope"]], [["extra"]], [["--evidence"]], [["--evidence", "--keep-stage"]], [["--evidence", "a", "--evidence", "b"]]] as [string[]][])("parseVerifyArgs %j is refused", (argv) => {
    expect(() => parseVerifyArgs(argv)).toThrow();
  });
});

const supplied = resolve(REPO, SUPPLIED_COMBINED_RELEASE);
const suppliedPresent = existsSync(join(supplied, "manifests", "compatibility.json"));

describe.skipIf(!suppliedPresent)("clean external verification against the supplied combined release", () => {
  test(
    "verifies all three released SDKs from work/sdk-release-combined-20261228T1032Z without workspace resolution",
    async () => {
      const lines: string[] = [];
      const report = await verifyExternalSdks({ out: supplied, log: (line) => lines.push(line) });
      expect(report.failures, lines.join("\n")).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.stageRetained).toBe(false);
      expect(report.summary.failed).toBe(0);
      expect(report.summary.passed).toBe(report.summary.checks);
      expect(report.sha).toEqual([
        expect.objectContaining({ kind: "client-sdk", files: 139, verified: 139, mismatched: [], missingOnDisk: [], extraOnDisk: [], integrityOk: true }),
        expect.objectContaining({ kind: "plugin-sdk", files: 3, verified: 3, mismatched: [], missingOnDisk: [], extraOnDisk: [], integrityOk: true }),
        expect.objectContaining({ kind: "ui-sdk", files: 27, verified: 27, mismatched: [], missingOnDisk: [], extraOnDisk: [], integrityOk: true }),
      ]);
      expect(report.examples.client).toBe("verified");
      expect(report.examples.uiPlugin).toBe("verified");
      expect(report.examples.plugin).toBe("verified");
      const checks = new Map(report.checks.map((check) => [check.id, check]));
      expect(checks.get("stage:location")?.ok).toBe(true);
      expect(checks.get("stage:fallback-barrier")?.ok).toBe(true);
      for (const kind of EXTERNAL_SDK_KINDS) {
        expect(checks.get(`resolve:${kind}:public`)?.ok).toBe(true);
        expect(checks.get(`resolve:${kind}:no-workspace`)?.ok).toBe(true);
        expect(checks.get(`resolve:${kind}:no-workspace`)?.detail).toContain("fallback barrier");
        expect(checks.get(`stage:${kind}:node-modules`)?.ok).toBe(true);
        expect(checks.get(`stage:${kind}:sdk-copy`)?.ok).toBe(true);
      }
      expect(checks.get("types:client-sdk:bundler")?.ok).toBe(true);
      expect(checks.get("browser:client-sdk:safe")?.ok).toBe(true);
      expect(checks.get("types:plugin-sdk")?.ok).toBe(true);
      expect(checks.get("runtime:plugin-sdk")?.ok).toBe(true);
      expect(checks.get("types:ui-sdk")?.ok).toBe(true);
      expect(checks.get("browser:ui-sdk:safe")?.ok).toBe(true);
      expect(checks.get("example:client:run")?.ok).toBe(true);
      expect(checks.get("example:ui-plugin:build")?.ok).toBe(true);
      expect(checks.get("example:ui-plugin:run")?.ok).toBe(true);
      expect(checks.get("example:plugin:manifest")?.ok).toBe(true);
      expect(checks.get("example:plugin:public-imports")?.ok).toBe(true);
      expect(checks.get("example:plugin:types")?.ok).toBe(true);
      expect(checks.get("example:plugin:test")?.ok).toBe(true);
      const clientStaged = report.staged["client-sdk"];
      expect(clientStaged?.thirdParty["zod"]?.version).toBe("4.6.7");
      expect(Object.keys(clientStaged?.thirdParty ?? {})).toEqual(["zod"]);
      const uiStaged = report.staged["ui-sdk"];
      expect(Object.keys(uiStaged?.thirdParty ?? {}).sort()).toEqual(["@types/react", "@typescript/typescript-win32-x64", "csstype", "react", "typescript"]);
      const pluginStaged = report.staged["plugin-sdk"];
      for (const name of ["@deepseek-ai/cordis", "@modelcontextprotocol/sdk", "@types/react", "zod"]) {
        expect(pluginStaged?.thirdParty[name]).toBeDefined();
      }
      expect(Object.values(report.staged).every((entry) => entry.thirdParty[`${SCOPE}core`] === undefined)).toBe(true);
    },
    180_000,
  );

  test(
    "fails verification when the required examples/plugin example is missing",
    async () => {
      const examplesRoot = tempDir("verify-external-sdks-examples-");
      for (const name of ["client", "ui-plugin"]) {
        cpSync(join(REPO, "examples", name), join(examplesRoot, name), {
          recursive: true,
          filter: (source) => !/(?:^|[\\/])(?:node_modules|dist)(?:[\\/]|$)/.test(source),
        });
      }
      const lines: string[] = [];
      const report = await verifyExternalSdks({ out: supplied, examplesRoot, log: (line) => lines.push(line) });
      expect(report.ok).toBe(false);
      expect(report.summary.failed).toBe(1);
      expect(report.examples.plugin).toBe("missing");
      expect(report.examples.client).toBe("verified");
      expect(report.examples.uiPlugin).toBe("verified");
      const checks = new Map(report.checks.map((check) => [check.id, check]));
      expect(checks.get("example:plugin:present")?.ok).toBe(false);
      expect(checks.get("example:plugin:present")?.detail).toContain("examples/plugin is required");
      expect(report.failures.some((line) => line.startsWith("example:plugin:present:"))).toBe(true);
    },
    180_000,
  );
});

describe("SDK resolution classification", () => {
  const runtimeTargets = {
    "abort-controller": "abort-controller",
    buffer: "node:buffer",
    events: "node:events",
    "node-fetch": "node-fetch",
    process: "node:process",
    punycode: "node:punycode",
    string_decoder: "node:string_decoder",
    undici: "undici",
    ws: "ws",
  };

  test("accepts the nine Bun loader results reported for all three fresh SDKs", () => {
    expect(forbiddenResolutionProblems(Object.keys(runtimeTargets), runtimeTargets, true)).toEqual([]);
    expect(forbiddenResolutionProblems([SCOPE + "core"], { [SCOPE + "core"]: null }, true)).toEqual([]);
  });

  test.each([
    ["fs", "node:fs"],
    ["node:fs", "fs"],
    ["node:fs/promises", "node:fs/promises"],
  ])("recognizes the matching native builtin %s -> %s", (specifier, target) => {
    expect(isRuntimeBuiltinResolution(specifier, target, false)).toBe(true);
  });

  test.each(["abort-controller", "node-fetch", "undici", "ws", "bun"])("Bun-only identifier %s is not accepted under Node", specifier => {
    expect(isRuntimeBuiltinResolution(specifier, specifier, false)).toBe(false);
  });

  test.each([
    ["unknown-package", "unknown-package"],
    ["unknown-package", "node:fs"],
    ["events", "node:buffer"],
    ["buffer", "/workspace/node_modules/buffer/index.js"],
    ["node-fetch", "./node-fetch.js"],
    ["ws", "C:/workspace/node_modules/ws/index.js"],
    ["undici", "//server/share/undici.js"],
    ["abort-controller", "file:///workspace/abort-controller.js"],
    ["node-fetch", "node:node-fetch"],
    ["ws", ""],
  ])("rejects unknown or file alias %s -> %s", (specifier, target) => {
    expect(isRuntimeBuiltinResolution(specifier, target, true)).toBe(false);
    expect(forbiddenResolutionProblems([specifier], { [specifier]: target }, true)).toHaveLength(1);
  });

  test.each([undefined, null, {}, { ws: undefined }, { ws: false }, { ws: {} }])("rejects missing or malformed forbidden results %j", report => {
    expect(forbiddenResolutionProblems(["ws"], report, true)).toHaveLength(1);
  });

  function project() {
    const fixture = tempDir("sdk-resolution-");
    const sdk = join(fixture, "node_modules/@agent-harness/client-sdk");
    mkdirSync(sdk, { recursive: true });
    const entry = join(sdk, "index.js");
    writeFileSync(entry, "export {};");
    return { fixture, sdk, entry };
  }
  const spec = EXTERNAL_SDK_NAMES["client-sdk"];

  test("accepts an existing public SDK file inside its isolated fixture", () => {
    const { fixture, sdk, entry } = project();
    expect(publicResolutionProblems([spec], { [spec]: entry }, sdk, fixture)).toEqual([]);
  });

  test.each(["builtin", "relative", "missing", "absolute escape", "prefix sibling", "directory", "omitted result"])("rejects public resolution %s", kind => {
    const { fixture, sdk } = project();
    const outside = tempDir("sdk-resolution-outside-");
    const escaped = join(outside, "index.js");
    writeFileSync(escaped, "export {};");
    const sibling = sdk + "-other";
    mkdirSync(sibling);
    writeFileSync(join(sibling, "index.js"), "export {};");
    const targets: Record<string, string> = {
      builtin: "node:fs",
      relative: "./index.js",
      missing: join(sdk, "absent.js"),
      "absolute escape": escaped,
      "prefix sibling": join(sibling, "index.js"),
      directory: sdk,
    };
    const report = kind === "omitted result" ? {} : { [spec]: targets[kind] };
    expect(publicResolutionProblems([spec], report, sdk, fixture)).toHaveLength(1);
  });

  test("rejects a public entry whose containing symlink escapes the fixture", () => {
    const { fixture, sdk } = project();
    const outside = tempDir("sdk-resolution-link-target-");
    writeFileSync(join(outside, "index.js"), "export {};");
    const link = join(sdk, "linked");
    symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    expect(publicResolutionProblems([spec], { [spec]: join(link, "index.js") }, sdk, fixture)).toHaveLength(1);
  });
});

describe("owned external SDK stage disposition", () => {
  function stageReport(path: string, ok: boolean): ExternalSdkReport {
    return { out: "synthetic", ok, checks: [{ id: "synthetic", ok, detail: "fixture" }], failures: ok ? [] : ["synthetic: fixture"], sha: [], manifestVersion: "0.0.0",
      stageRoot: path, stageRetained: true, staged: {}, examples: { client: "synthetic", plugin: "synthetic", uiPlugin: "synthetic" }, summary: { checks: 1, passed: ok ? 1 : 0, failed: ok ? 0 : 1 } };
  }
  test.each([
    { name: "ordinary success", ok: true, evidence: false, sealFails: false, keep: false, retained: false },
    { name: "ordinary failure", ok: false, evidence: false, sealFails: false, keep: false, retained: false },
    { name: "successful replay", ok: true, evidence: true, sealFails: false, keep: false, retained: true },
    { name: "failed replay", ok: false, evidence: true, sealFails: false, keep: false, retained: false },
    { name: "sealing failure", ok: true, evidence: true, sealFails: true, keep: false, retained: false },
    { name: "explicit failed retention", ok: false, evidence: true, sealFails: false, keep: true, retained: true },
    { name: "explicit sealing-failure retention", ok: true, evidence: true, sealFails: true, keep: true, retained: true },
  ])("$name uses its final outcome", async row => {
    const stage = createExternalSdkStage(tempDir("sdk-stage-owner-"));
    let seals = 0, diagnostic: ExternalSdkReport | undefined;
    const evidence = row.evidence ? {
      finish: async () => { seals++; expect(existsSync(stage.path)).toBe(true); if (row.sealFails) throw Error("synthetic sealing failure"); },
      failed: (report: ExternalSdkReport) => { diagnostic = report; },
    } : undefined;
    const result = await settleExternalSdkStage(stageReport(stage.path, row.ok), stage, row.keep, evidence);
    expect(existsSync(stage.path)).toBe(row.retained);
    expect(result.stageRetained).toBe(row.retained);
    expect(seals).toBe(row.evidence && row.ok ? 1 : 0);
    if (row.evidence && (!row.ok || row.sealFails)) expect(diagnostic).toBe(result);
  });
  test("replacement stage identity is never removed", async () => {
    const stage = createExternalSdkStage(tempDir("sdk-stage-owner-"));
    renameSync(stage.path, stage.path + "-original"); mkdirSync(stage.path); writeFileSync(join(stage.path, "replacement.txt"), "not this run");
    const result = await settleExternalSdkStage(stageReport(stage.path, false), stage, false);
    expect(result.checks.some(check => check.id === "stage:cleanup" && !check.ok)).toBe(true);
    expect(readFileSync(join(stage.path, "replacement.txt"), "utf8")).toBe("not this run");
  });
});

test("shared resolution specs retain sibling SDK and blocked ancestor checks", () => {
  const specs = resolutionSpecifiers("plugin-sdk", { exports: { ".": {}, "./testing": {} } }, ["blocked-package"]);
  expect(specs.publicSpecs).toEqual([EXTERNAL_SDK_NAMES["plugin-sdk"], EXTERNAL_SDK_NAMES["plugin-sdk"] + "/testing"]);
  expect(specs.forbiddenSpecs).toContain(EXTERNAL_SDK_NAMES["client-sdk"]);
  expect(specs.forbiddenSpecs).toContain("blocked-package");
});
