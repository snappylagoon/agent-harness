import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { UI_CONTRACT } from "../../packages/protocol/src/wire/Ui";
import { PROTOCOL_MAX_VERSION, PROTOCOL_MIN_VERSION, PROTOCOL_VERSION } from "../../packages/protocol/src/wire/Version";
import {
  COMPATIBILITY_MANIFEST_PATH,
  COMPATIBILITY_SCHEMA_VERSION,
  coordinatedVersion,
  hostContract,
  parseArgs,
  releaseIntegrity,
  runSdkRelease,
  SDK_RELEASE_DIR,
  SDK_RELEASES,
  SDK_RELEASE_KINDS,
  sourceSdkVersions,
  type CompatibilityManifest,
  type SdkReleaseKind,
  type SdkReleaseProducer,
} from "../../scripts/SdkRelease";

import { preflightSdkReleaseOutput, requireSdkReleaseSource, sdkReleaseOutputs, sdkReleaseRelativeBinding } from "../../scripts/SdkReleaseEvidence";

const REPO = resolve(import.meta.dir, "../..");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const DEFAULT_PEERS: Record<SdkReleaseKind, Record<string, string>> = {
  "client-sdk": { zod: "^4.6.7" },
  "plugin-sdk": { "@deepseek-ai/cordis": "^4.1.0", zod: "^4.6.7" },
  "ui-sdk": { react: "^19.0.0" },
};

type FixtureSpec = {
  readonly versions?: Partial<Record<SdkReleaseKind, string>>;
  readonly hostName?: string;
  readonly hostVersion?: string;
  readonly protocol?: { readonly current: number; readonly min: number; readonly max: number };
  readonly uiContract?: number;
};

function fixtureRoot(spec: FixtureSpec = {}): string {
  const root = mkdtempSync(join(tmpdir(), "sdk-release-"));
  roots.push(root);
  writeFileSync(join(root, "package.json"), JSON.stringify({
    name: spec.hostName ?? HARNESS_NAME,
    version: spec.hostVersion ?? "0.1.0",
    private: true,
    workspaces: ["sdks/*", "packages/*"],
  }));
  for (const kind of SDK_RELEASE_KINDS) {
    const dir = join(root, "sdks", kind);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({
      name: `@agent-harness/${kind}`,
      version: spec.versions?.[kind] ?? "0.1.0",
    }));
  }
  const wire = join(root, "packages", "protocol", "src", "wire");
  mkdirSync(wire, { recursive: true });
  const protocol = spec.protocol ?? { current: 1, min: 1, max: 1 };
  writeFileSync(join(wire, "Version.ts"), `export const PROTOCOL_VERSION = ${protocol.current};\nexport const PROTOCOL_MIN_VERSION = ${protocol.min};\nexport const PROTOCOL_MAX_VERSION = ${protocol.max};\n`);
  writeFileSync(join(wire, "Ui.ts"), `export const UI_CONTRACT = ${spec.uiContract ?? 9};\n`);
  return root;
}

function validPackage(kind: SdkReleaseKind, version = "0.1.0"): Record<string, unknown> {
  return {
    name: `@agent-harness/${kind}`,
    version,
    type: "module",
    exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
    peerDependencies: DEFAULT_PEERS[kind],
  };
}

type SdkOutput = {
  readonly packageJson?: Record<string, unknown> | string;
  readonly files?: Record<string, string>;
  readonly skip?: readonly string[];
};

function writeSdkOutput(out: string, kind: SdkReleaseKind, options: SdkOutput = {}): void {
  mkdirSync(out, { recursive: true });
  const pkg = options.packageJson ?? validPackage(kind);
  const defaults: Record<string, string> = {
    "package.json": typeof pkg === "string" ? pkg : `${JSON.stringify(pkg, null, 2)}\n`,
    "index.js": `export const sdk = ${JSON.stringify(kind)};\n`,
    "index.d.ts": `export declare const sdk: string;\n`,
  };
  for (const [name, content] of Object.entries({ ...defaults, ...(options.files ?? {}) })) {
    if (options.skip?.includes(name) === true) continue;
    writeFileSync(join(out, name), content);
  }
}

function validProducers(
  version = "0.1.0",
  calls?: string[],
  overrides: Partial<Record<SdkReleaseKind, SdkReleaseProducer>> = {},
): Record<SdkReleaseKind, SdkReleaseProducer> {
  return {
    "client-sdk": async (out) => { calls?.push(out); writeSdkOutput(out, "client-sdk", { packageJson: validPackage("client-sdk", version) }); },
    "plugin-sdk": async (out) => { calls?.push(out); writeSdkOutput(out, "plugin-sdk", { packageJson: validPackage("plugin-sdk", version) }); },
    "ui-sdk": async (out) => { calls?.push(out); writeSdkOutput(out, "ui-sdk", { packageJson: validPackage("ui-sdk", version) }); },
    ...overrides,
  };
}

describe("aggregate SDK release", () => {
  test("releases every SDK under dist/sdks and writes a compatibility manifest", async () => {
    const root = fixtureRoot();
    const dist = join(root, "dist");
    const calls: string[] = [];
    const manifest = await runSdkRelease({ root, log: () => {}, producers: validProducers("0.1.0", calls) });
    expect(calls).toEqual(SDK_RELEASE_KINDS.map((kind) => join(dist, "sdks", kind)));
    for (const kind of SDK_RELEASE_KINDS) {
      for (const file of ["package.json", "index.js", "index.d.ts"]) {
        expect(existsSync(join(dist, "sdks", kind, file))).toBe(true);
      }
    }
    const onDisk = JSON.parse(readFileSync(join(dist, "manifests", "compatibility.json"), "utf8")) as CompatibilityManifest;
    expect(onDisk).toEqual(manifest);
    expect(manifest.schemaVersion).toBe(COMPATIBILITY_SCHEMA_VERSION);
    expect(manifest.version).toBe("0.1.0");
    expect(manifest.generatedBy).toBe("scripts/SdkRelease.ts");
    expect(manifest.host).toEqual({ name: HARNESS_NAME, version: "0.1.0", protocol: { current: 1, min: 1, max: 1 }, uiContract: 9 });
    expect(Object.keys(manifest.sdks)).toEqual([...SDK_RELEASE_KINDS]);
    for (const kind of SDK_RELEASE_KINDS) {
      const sdk = manifest.sdks[kind];
      expect(sdk.name).toBe(`@agent-harness/${kind}`);
      expect(sdk.version).toBe("0.1.0");
      expect(sdk.path).toBe(`sdks/${kind}`);
      expect(sdk.exports).toEqual({ ".": { types: "./index.d.ts", default: "./index.js" } });
      expect(sdk.peerDependencies).toEqual(DEFAULT_PEERS[kind]);
      expect(sdk.dependencies).toEqual({});
      expect(sdk.compatibility.peers).toEqual(DEFAULT_PEERS[kind]);
      expect(sdk.compatibility.host.name).toBe(HARNESS_NAME);
      expect(sdk.compatibility.host.version).toBe("0.1.0");
      expect(Object.keys(sdk.files)).toEqual(["index.d.ts", "index.js", "package.json"]);
      for (const [name, file] of Object.entries(sdk.files)) {
        const bytes = readFileSync(join(dist, "sdks", kind, name));
        expect(file.size).toBe(bytes.length);
        expect(file.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      }
      expect(sdk.integrity).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(sdk.integrity).toBe(releaseIntegrity(sdk.files));
    }
    expect(manifest.sdks["client-sdk"].compatibility.host.protocol).toEqual({ current: 1, min: 1, max: 1 });
    expect(manifest.sdks["ui-sdk"].compatibility.host.uiContract).toBe(9);
    expect(manifest.sdks["plugin-sdk"].compatibility.host.protocol).toBeUndefined();
    expect(manifest.sdks["plugin-sdk"].compatibility.host.uiContract).toBeUndefined();
  });

  test("records the host contract read from its existing sources", async () => {
    const root = fixtureRoot({ hostName: "fixture-host", hostVersion: "1.4.0", protocol: { current: 3, min: 2, max: 3 }, uiContract: 11 });
    expect(hostContract(root)).toEqual({ name: "fixture-host", version: "1.4.0", protocol: { current: 3, min: 2, max: 3 }, uiContract: 11 });
    const manifest = await runSdkRelease({ root, log: () => {}, producers: validProducers() });
    expect(manifest.host).toEqual({ name: "fixture-host", version: "1.4.0", protocol: { current: 3, min: 2, max: 3 }, uiContract: 11 });
    expect(manifest.sdks["client-sdk"].compatibility.host.protocol).toEqual({ current: 3, min: 2, max: 3 });
    expect(manifest.sdks["ui-sdk"].compatibility.host.uiContract).toBe(11);
  });

  test("reads the live host contract from the repository", () => {
    const rootPkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { name: string; version: string };
    expect(hostContract(REPO)).toEqual({
      name: rootPkg.name,
      version: rootPkg.version,
      protocol: { current: PROTOCOL_VERSION, min: PROTOCOL_MIN_VERSION, max: PROTOCOL_MAX_VERSION },
      uiContract: UI_CONTRACT,
    });
  });

  test("records a non-default coordinated version", async () => {
    const root = fixtureRoot({ versions: { "client-sdk": "2.3.4", "plugin-sdk": "2.3.4", "ui-sdk": "2.3.4" } });
    const versions = sourceSdkVersions(root);
    expect(versions).toEqual({ "client-sdk": "2.3.4", "plugin-sdk": "2.3.4", "ui-sdk": "2.3.4" });
    expect(coordinatedVersion(versions)).toBe("2.3.4");
    const manifest = await runSdkRelease({ root, log: () => {}, producers: validProducers("2.3.4") });
    expect(manifest.version).toBe("2.3.4");
    for (const kind of SDK_RELEASE_KINDS) expect(manifest.sdks[kind].version).toBe("2.3.4");
  });

  test("rejects uncoordinated SDK versions before releasing anything", async () => {
    const root = fixtureRoot({ versions: { "client-sdk": "0.1.0", "plugin-sdk": "0.2.0", "ui-sdk": "0.1.0" } });
    const calls: string[] = [];
    await expect(runSdkRelease({ root, log: () => {}, producers: validProducers("0.1.0", calls) }))
      .rejects.toThrow("client-sdk 0.1.0, plugin-sdk 0.2.0, ui-sdk 0.1.0");
    expect(calls).toEqual([]);
    expect(existsSync(join(root, "dist", "manifests", "compatibility.json"))).toBe(false);
  });

  test("rejects a producer whose manifest version differs from the coordinated version", async () => {
    const root = fixtureRoot();
    const producers = validProducers("0.1.0", undefined, {
      "ui-sdk": async (out) => writeSdkOutput(out, "ui-sdk", { packageJson: validPackage("ui-sdk", "0.2.0") }),
    });
    await expect(runSdkRelease({ root, log: () => {}, producers }))
      .rejects.toThrow(/release output of ui-sdk is invalid[\s\S]*must equal the coordinated version 0\.1\.0/);
    expect(existsSync(join(root, "dist", "manifests", "compatibility.json"))).toBe(false);
  });

  test("clears stale artifacts and the previous manifest so a silent producer is rejected", async () => {
    const root = fixtureRoot();
    const dist = join(root, "dist");
    await runSdkRelease({ root, log: () => {}, producers: validProducers() });
    expect(existsSync(join(dist, "sdks", "ui-sdk", "index.js"))).toBe(true);
    expect(existsSync(join(dist, "manifests", "compatibility.json"))).toBe(true);
    const silent = validProducers("0.1.0", undefined, { "ui-sdk": async () => {} });
    await expect(runSdkRelease({ root, log: () => {}, producers: silent }))
      .rejects.toThrow(/release output of ui-sdk is invalid[\s\S]*missing/);
    expect(existsSync(join(dist, "sdks", "ui-sdk"))).toBe(false);
    expect(existsSync(join(dist, "manifests", "compatibility.json"))).toBe(false);
  });
});

type InvalidCase = readonly [label: string, kind: SdkReleaseKind, produce: (out: string) => void, message: string];

const withPackage = (kind: SdkReleaseKind, patch: Record<string, unknown>): Record<string, unknown> => ({ ...validPackage(kind), ...patch });

const INVALID_CASES: readonly InvalidCase[] = [
  ["an output folder that was never created", "ui-sdk", () => {}, "release directory is missing"],
  ["a missing package.json", "client-sdk", (out) => writeSdkOutput(out, "client-sdk", { skip: ["package.json"] }), "missing package.json"],
  ["a malformed package.json", "client-sdk", (out) => writeSdkOutput(out, "client-sdk", { packageJson: "{ not json" }), "not valid JSON"],
  ["a wrong package name", "client-sdk", (out) => writeSdkOutput(out, "client-sdk", { packageJson: withPackage("client-sdk", { name: "@agent-harness/wrong" }) }), 'must be "@agent-harness/client-sdk"'],
  ["a non-release version", "client-sdk", (out) => writeSdkOutput(out, "client-sdk", { packageJson: withPackage("client-sdk", { version: "latest" }) }), "is not a release version"],
  ["a missing runtime target", "ui-sdk", (out) => writeSdkOutput(out, "ui-sdk", { packageJson: withPackage("ui-sdk", { exports: { ".": { types: "./index.d.ts", default: "./missing.js" } } }) }), 'target "./missing.js" is missing'],
  ["missing declarations", "ui-sdk", (out) => writeSdkOutput(out, "ui-sdk", { packageJson: withPackage("ui-sdk", { exports: { ".": "./index.js" } }) }), "has no declarations target"],
  ["an empty runtime file", "plugin-sdk", (out) => writeSdkOutput(out, "plugin-sdk", { files: { "index.js": "" } }), 'target "./index.js" is empty'],
  ["a workspace dependency", "plugin-sdk", (out) => writeSdkOutput(out, "plugin-sdk", { packageJson: withPackage("plugin-sdk", { dependencies: { "@agent-harness/protocol": "workspace:*" } }) }), "uses a local or workspace range"],
  ["a source export", "client-sdk", (out) => writeSdkOutput(out, "client-sdk", { packageJson: withPackage("client-sdk", { exports: { ".": { types: "./index.d.ts", default: "./src/index.ts" } } }) }), "points into source"],
  ["a source-only repo condition", "client-sdk", (out) => writeSdkOutput(out, "client-sdk", { packageJson: withPackage("client-sdk", { exports: { ".": { repo: "./index.js", types: "./index.d.ts", default: "./index.js" } } }) }), 'source-only "repo" condition'],
  ["an export escaping the release folder", "ui-sdk", (out) => writeSdkOutput(out, "ui-sdk", { packageJson: withPackage("ui-sdk", { exports: { ".": { types: "./index.d.ts", default: "./../outside.js" } } }) }), "escapes the release folder"],
];

describe("invalid release outputs", () => {
  test.each(INVALID_CASES)("%s is rejected without a manifest", async (_label, kind, produce, message) => {
    const root = fixtureRoot();
    const producers = validProducers("0.1.0", undefined, { [kind]: async (out: string) => produce(out) });
    await expect(runSdkRelease({ root, log: () => {}, producers })).rejects.toThrow(message);
    expect(existsSync(join(root, "dist", "manifests", "compatibility.json"))).toBe(false);
  });
});

describe("lazy producer loading", () => {
  test("fails clearly when a sibling producer is absent", async () => {
    const root = fixtureRoot();
    await expect(runSdkRelease({ root, log: () => {} }))
      .rejects.toThrow(/release of client-sdk failed: missing scripts\/ClientSdkRelease\.ts \(expected export releaseClientSdk\)/);
    expect(existsSync(join(root, "dist", "manifests", "compatibility.json"))).toBe(false);
  });

  test("rejects a sibling module that does not export the agreed function", async () => {
    const root = fixtureRoot();
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts", "ClientSdkRelease.ts"), "export const nope = 1;\n");
    await expect(runSdkRelease({ root, log: () => {} }))
      .rejects.toThrow(/ClientSdkRelease\.ts does not export releaseClientSdk\(out: string\)/);
  });

  test("lazy-loads sibling producers from the repository scripts folder", async () => {
    const root = fixtureRoot();
    const scripts = join(root, "scripts");
    mkdirSync(scripts, { recursive: true });
    const moduleSource = (kind: SdkReleaseKind, signature: string): string => {
      const manifest = `${JSON.stringify(validPackage(kind), null, 2)}\n`;
      const lines = [
        'import { mkdirSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `export async function ${signature} {`,
        '  mkdirSync(out, { recursive: true });',
        `  writeFileSync(join(out, "package.json"), ${JSON.stringify(manifest)});`,
        `  writeFileSync(join(out, "index.js"), ${JSON.stringify(`export const sdk = ${JSON.stringify(kind)};\n`)});`,
        `  writeFileSync(join(out, "index.d.ts"), ${JSON.stringify("export declare const sdk: string;\n")});`,
        "}",
        "",
      ];
      return lines.join("\n");
    };
    writeFileSync(join(scripts, "ClientSdkRelease.ts"), moduleSource("client-sdk", "releaseClientSdk(out: string): Promise<void>"));
    writeFileSync(join(scripts, "PluginSdkRelease.ts"), moduleSource("plugin-sdk", "runRelease(out: string, _log?: (line: string) => void, _root?: string): Promise<void>"));
    writeFileSync(join(scripts, "UiSdkRelease.ts"), moduleSource("ui-sdk", "releaseUiSdk(out: string): Promise<void>"));
    const manifest = await runSdkRelease({ root, log: () => {} });
    expect(manifest.version).toBe("0.1.0");
    for (const kind of SDK_RELEASE_KINDS) {
      expect(existsSync(join(root, "dist", "sdks", kind, "index.js"))).toBe(true);
      expect(manifest.sdks[kind].version).toBe("0.1.0");
    }
    expect(existsSync(join(root, "dist", "manifests", "compatibility.json"))).toBe(true);
  });
});

describe("arguments and root wiring", () => {
  test.each([
    [[], {}],
    [["--out", "out"], { out: "out" }],
    [["--out", "out", "--evidence", "work/proof", "--evidence-root", ".."], { out: "out", evidence: "work/proof", evidenceRoot: ".." }],
  ] as [string[], object][])("parseArgs %j", (argv, expected) => {
    expect(parseArgs(argv)).toEqual(expected);
  });

  test.each([[["--out"]], [["--out", ""]], [["--out", "--other"]], [["--evidence"]], [["--evidence", ""]], [["--evidence-root", ".."]], [["--nope"]], [["extra"]]] as [string[]][])("parseArgs %j is refused", (argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });

  test("root scripts wire the aggregate build and keep the legacy plugin SDK build", () => {
    const scripts = (JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
    expect(scripts["build:sdks"]).toBe("bun scripts/SdkRelease.ts");
    expect(scripts["build:plugin-sdk"]).toBe("bun scripts/PluginSdkRelease.ts");
    expect(scripts["build:client-sdk"]).toBe("bun scripts/ClientSdkRelease.ts");
    expect(scripts["build:ui-sdk"]).toBe("bun scripts/UiSdkRelease.ts");
    expect(SDK_RELEASE_DIR).toBe("dist/sdks");
    expect(COMPATIBILITY_MANIFEST_PATH).toBe("dist/manifests/compatibility.json");
    expect(SDK_RELEASES["plugin-sdk"]).toEqual({
      name: "@agent-harness/plugin-sdk",
      sdk: "plugin",
      outDir: "sdks/plugin-sdk",
      module: "PluginSdkRelease.ts",
      exportName: "runRelease",
    });
  });
});

// Synthetic release writers only. This exercises the real capture/coordinator
// with a clean temporary Git owner, never a published Harness SDK acceptance run.
async function evidenceOwner(mode: "success" | "failure" | "dirty-after" = "success") {
  const root = fixtureRoot(), scripts = join(root, "scripts");
  for (const name of ["SdkRelease.ts", "SdkReleaseEvidence.ts", "ExternalSdkEvidence.ts", "PluginSdkPaths.ts", "EnsureWorkspace.ts", "golden/Provenance.ts", "golden/BunCommand.ts"]) {
    const target = join(scripts, name); mkdirSync(dirname(target), { recursive: true }); cpSync(join(REPO, "scripts", name), target);
  }
  for (const kind of SDK_RELEASE_KINDS) {
    const definition = SDK_RELEASES[kind];
    const source = [
      'import { mkdirSync, writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      `export async function ${definition.exportName}(out: string) {`,
      ...(mode === "failure" && kind === "client-sdk" ? ['throw new Error("synthetic release failure");'] : []),
      'mkdirSync(out, { recursive: true });',
      `writeFileSync(join(out, "package.json"), ${JSON.stringify(JSON.stringify(validPackage(kind)))});`,
      `writeFileSync(join(out, "index.js"), ${JSON.stringify("export const synthetic = true;\n")});`,
      `writeFileSync(join(out, "index.d.ts"), ${JSON.stringify("export declare const synthetic: true;\n")});`,
      ...(mode === "dirty-after" && kind === "client-sdk" ? ['writeFileSync(join(import.meta.dir, "..", "dirty.txt"), "synthetic dirty source");'] : []),
      '}',
    ].join("\n");
    writeFileSync(join(scripts, definition.module), source);
  }
  writeFileSync(join(root, ".gitignore"), "work/\ndist/\n");
  for (const args of [["init", "--quiet"], ["add", "."], ["-c", "core.hooksPath=", "-c", "commit.gpgSign=false", "-c", "user.name=Synthetic Fixture", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "synthetic SDK release owner"]]) {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 5000, windowsHide: true });
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") throw Error("STALE: synthetic release Git fixture");
    if (result.status !== 0) throw Error("Synthetic release Git fixture failed: " + result.stderr);
  }
  const owner = await import(pathToFileURL(join(scripts, "SdkRelease.ts")).href) as typeof import("../../scripts/SdkRelease");
  return { root, owner, out: join(root, "work/release"), directory: join(root, "work/proof") };
}

describe("opt-in release evidence", () => {
  test("rejects injected producers before any build or capture output", async () => {
    await expect(runSdkRelease({ root: REPO, evidence: "work/not-created", producers: validProducers() })).rejects.toThrow("injected producers");
  });

  test("synthetic clean coordinator run binds real child logs and generated bytes", async () => {
    const row = await evidenceOwner();
    await row.owner.runSdkRelease({ out: row.out, evidence: row.directory, log: () => {} });
    const proof = JSON.parse(readFileSync(join(row.directory, "evidence.json"), "utf8"));
    requireSdkReleaseSource(proof.source);
    expect(proof.producer).toBe("sdk-release@1");
    expect(Object.keys(proof.outputs).length).toBe(9);
    const command = JSON.parse(readFileSync(join(row.root, proof.command.path), "utf8"));
    expect(command.args).toEqual(["--no-env-file", "--no-install", join(row.root, "scripts/SdkRelease.ts"), "--out", row.out]);
    expect(command.status).toBe(0); expect(command.complete).toBe(true);
    const measured = sdkReleaseOutputs(row.out, row.root);
    expect(proof.outputs).toEqual(measured.outputs);
    expect(command.stdout).toContain("write compatibility manifest");
    await expect(row.owner.runSdkRelease({ out: row.out, evidence: row.directory, log: () => {} })).rejects.toThrow("fresh");
  }, 30_000);

  test.each(["failure", "dirty-after"] as const)("synthetic %s retains diagnostics without success proof", async mode => {
    const row = await evidenceOwner(mode);
    await expect(row.owner.runSdkRelease({ out: row.out, evidence: row.directory, log: () => {} })).rejects.toThrow();
    expect(existsSync(join(row.directory, "evidence.json"))).toBe(false);
    expect(JSON.parse(readFileSync(join(row.directory, "failure.json"), "utf8")).status).toBe("failed");
    const command = JSON.parse(readFileSync(join(row.directory, "command.json"), "utf8"));
    expect(command.status === 0).toBe(mode === "dirty-after");
  }, 30_000);
});

test.each([
  { name: "dirty before", source: { before: "a".repeat(40), after: "a".repeat(40), cleanBefore: false, cleanAfter: true } },
  { name: "dirty after", source: { before: "a".repeat(40), after: "a".repeat(40), cleanBefore: true, cleanAfter: false } },
  { name: "changed revision", source: { before: "a".repeat(40), after: "b".repeat(40), cleanBefore: true, cleanAfter: true } },
])("release evidence refuses $name", ({ source }) => {
  expect(() => requireSdkReleaseSource(source)).toThrow();
});
test("release bindings preserve measured digest/size and refuse an escaping file", () => {
  const binding = { path: join(REPO, "work/synthetic-release/index.js"), sha256: "f".repeat(64), bytes: 42 };
  expect(sdkReleaseRelativeBinding(REPO, binding)).toEqual({ ...binding, path: "work/synthetic-release/index.js" });
  expect(() => sdkReleaseRelativeBinding(join(REPO, "sdks"), binding)).toThrow("escaped");
});
test("release evidence rejects output drift against the generated manifest", async () => {
  const root = fixtureRoot();
  await runSdkRelease({ root, log: () => {}, producers: validProducers() });
  writeFileSync(join(root, "dist/sdks/plugin-sdk/index.js"), "changed generated output\n");
  expect(() => sdkReleaseOutputs(join(root, "dist"), root)).toThrow("digest differs");
});

test("dirty source blocks opt-in capture before directory creation", async () => {
  const row = await evidenceOwner();
  writeFileSync(join(row.root, "package.json"), readFileSync(join(row.root, "package.json"), "utf8") + "\n");
  await expect(row.owner.runSdkRelease({ out: row.out, evidence: row.directory, log: () => {} })).rejects.toThrow("clean source before");
  expect(existsSync(row.directory) || existsSync(row.out)).toBe(false);
}, 30_000);

test.each(["manifests", "sdks", "sdks/client-sdk", "sdks/ui-sdk/nested"])("release preflight refuses linked output %s before child mutations", relativePath => {
  const root = fixtureRoot(), outside = fixtureRoot(), out = join(root, "dist"), link = join(out, relativePath);
  mkdirSync(dirname(link), { recursive: true }); symlinkSync(outside, link, "junction");
  const marker = join(outside, "untouched.txt"); writeFileSync(marker, "owned elsewhere");
  expect(() => preflightSdkReleaseOutput(out)).toThrow("Linked evidence ancestor");
  expect(readFileSync(marker, "utf8")).toBe("owned elsewhere");
});
test("release preflight allows missing output without creating it", () => {
  const out = join(fixtureRoot(), "new-output");
  preflightSdkReleaseOutput(out);
  expect(existsSync(out)).toBe(false);
});
