import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ExternalSdkEvidenceCapture, externalSdkCommandIds, requireExternalSdkEvidence } from "../../scripts/ExternalSdkEvidence";
import type { ExternalSdkEvidence } from "../../scripts/ExternalSdkEvidence";
import { materializeEvidenceCompiler } from "../../scripts/VerifyExternalSdks";
import type { ExternalSdkReport } from "../../scripts/VerifyExternalSdks";
import { bindFile } from "../../scripts/golden/Provenance";

// Synthetic filesystem/capture lifecycle only: no SDK build, compiler or consumer is executed.
const kinds = ["client-sdk", "plugin-sdk", "ui-sdk"] as const;
function text(path: string, value: string) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); }
function setup() {
  const work = resolve(import.meta.dir, "../../work"); mkdirSync(work, { recursive: true });
  const root = mkdtempSync(join(work, "synthetic-sdk-capture-"));
  try {
    text(join(root, ".gitignore"), ["work/", "node_modules/", ""].join(String.fromCharCode(10)));
    for (const name of ["VerifyExternalSdks.ts", "ExternalSdkEvidence.ts", "golden/Provenance.ts"]) text(join(root, "scripts", name), "// synthetic producer source\n");
    for (const args of [["init", "--quiet"], ["add", "."], ["-c", "core.hooksPath=", "-c", "commit.gpgSign=false", "-c", "user.name=Synthetic Fixture", "-c", "user.email=synthetic@example.invalid", "commit", "--quiet", "-m", "synthetic capture source"]]) {
      const result = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: 5000, windowsHide: true });
      if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") throw Error("STALE: synthetic Git fixture");
      if (result.status !== 0) throw Error("Synthetic Git fixture failed: " + result.stderr);
    }
    text(join(root, "node_modules/synthetic-fallback-input/package.json"), JSON.stringify({ name: "synthetic-fallback-input", version: "1.0.0" }));
    const out = join(root, "work/release"), directory = join(root, "work/evidence");
    const exports = { ".": { types: "./index.d.ts", default: "./index.js" } };
    const sdks: Record<string, { files: Record<string, { sha256: string; size: number }> }> = {};
    for (const kind of kinds) {
      const release = join(out, "sdks", kind), sdk = join(root, "work", kind, `node_modules/@${HARNESS_NAME}`, kind);
      const contents = { "index.js": "export const synthetic = true;\n", "index.d.ts": "export declare const synthetic: true;\n", "package.json": JSON.stringify({ name: `@${HARNESS_NAME}/` + kind, exports }) };
      sdks[kind] = { files: {} };
      for (const [name, content] of Object.entries(contents)) {
        text(join(release, name), content); text(join(sdk, name), content);
        const file = bindFile(join(release, name)); sdks[kind]!.files[name] = { sha256: file.sha256, size: file.bytes };
      }
    }
    text(join(out, "manifests/compatibility.json"), JSON.stringify({ sdks }));
    const report: ExternalSdkReport = { out, ok: true, checks: [{ id: "synthetic", ok: true, detail: "not acceptance" }], failures: [], sha: [], manifestVersion: "0.0.0",
      stageRoot: join(root, "work"), stageRetained: true, staged: {}, examples: { client: "verified", plugin: "verified", uiPlugin: "verified" }, summary: { checks: 1, passed: 1, failed: 0 } };
    return { root, out, directory, exports, sdks, report };
  } catch (error) { rmSync(root, { recursive: true, force: true }); throw error; }
}
function stageBarrier(capture: ExternalSdkEvidenceCapture, row: ReturnType<typeof setup>) {
  const names = capture.fallbackBarrier(join(row.root, "work"));
  for (const name of names) text(join(row.root, "work/node_modules", ...name.split("/"), "package.json"), JSON.stringify({ name, version: "0.0.0", type: "module", exports: {} }));
  return names;
}
async function populate(row: ReturnType<typeof setup>) {
  const capture = await ExternalSdkEvidenceCapture.start(row.root, row.out, row.directory);
  const names = stageBarrier(capture, row);
  for (const kind of kinds) {
    const fixture = join(row.root, "work", kind), sdk = join(fixture, `node_modules/@${HARNESS_NAME}`, kind);
    capture.register(kind, fixture, sdk, join(row.out, "sdks", kind), row.exports, row.sdks[kind]!.files, names.filter(name => name !== `@${HARNESS_NAME}/${kind}`));
    text(join(fixture, "probe.ts"), "// synthetic input\n"); text(join(fixture, "tsconfig.json"), "{}\n");
    const metadata = join(fixture, "bundle-inputs.json"), output = join(fixture, "bundle.js");
    text(output, "// synthetic bundle\n"); text(metadata, JSON.stringify({ inputs: { [join(sdk, "index.js")]: { bytes: bindFile(join(sdk, "index.js")).bytes } } }));
    for (const id of externalSdkCommandIds[kind]) {
      const types = id.startsWith("types:") || id.endsWith(":types");
      const args = types ? ["probe.ts", "--noEmit", "--listFiles", "-p", "tsconfig.json"] : id === "bundle" ? ["-e", `await Bun.write(${JSON.stringify(metadata)}, "synthetic");`] : ["probe.ts"];
      const stdout = types ? join(sdk, "index.d.ts") + "\n" : id === "bundle" ? output + "\n" : "synthetic output\n";
      capture.command(fixture, id, args, capture.inputs(fixture, args), { status: 0, stdout, stderr: "", timedOut: false }, 1, 2);
      if (types) capture.types(kind, id, stdout);
      if (id === "bundle") capture.bundle(fixture, metadata, output);
      if (id === "resolve") capture.resolution(kind, { [`@${HARNESS_NAME}/` + kind]: join(sdk, "index.js") });
    }
  }
  capture.line("OK   synthetic: not acceptance");
  return capture;
}

test("synthetic end-to-end capture retains original inventories and immutable diagnostics", async () => {
  const row = setup();
  try {
    const capture = await populate(row); await capture.finish(row.report);
    const path = join(row.directory, "verification.json"), original = readFileSync(path, "utf8");
    const evidence = JSON.parse(readFileSync(join(row.directory, "evidence.json"), "utf8")) as ExternalSdkEvidence;
    requireExternalSdkEvidence(evidence);
    expect(evidence.commands.length).toBe(Object.values(externalSdkCommandIds).flat().length);
    expect(evidence.consumers["client-sdk"]!.bundleRuns[0]!.metadata.sha256).toBe(bindFile(join(row.root, "work/client-sdk/bundle-inputs.json")).sha256);
    capture.failed({ ...row.report, ok: false });
    expect(() => capture.failed({ ...row.report, ok: false })).toThrow();
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(JSON.parse(readFileSync(join(row.directory, "failure.json"), "utf8")).ok).toBe(false);
  } finally { rmSync(row.root, { recursive: true, force: true }); }
});

test.each(["linked ancestor", "direct linked parent"])("capture refuses %s before creating output", async mode => {
  const row = setup();
  try {
    const target = join(row.root, "work/target"); mkdirSync(target, { recursive: true });
    const link = join(row.root, "work/linked"); symlinkSync(target, link, "junction");
    const path = mode === "linked ancestor" ? join(link, "nested/evidence") : join(link, "evidence");
    await expect(ExternalSdkEvidenceCapture.start(row.root, row.out, path)).rejects.toThrow("Linked evidence ancestor");
    expect(existsSync(join(target, "evidence")) || existsSync(join(target, "nested"))).toBe(false);
  } finally { rmSync(row.root, { recursive: true, force: true }); }
});

test.each(["metadata", "compiler input", "manifest"])("capture rejects changed original %s", async changed => {
  const row = setup();
  try {
    const capture = await populate(row);
    const path = changed === "metadata" ? join(row.root, "work/client-sdk/bundle-inputs.json") : changed === "compiler input" ? join(row.root, `work/client-sdk/node_modules/@${HARNESS_NAME}/client-sdk/index.d.ts`) : join(row.out, "manifests/compatibility.json");
    text(path, "changed original\n");
    await expect(capture.finish(row.report)).rejects.toThrow();
    expect(existsSync(join(row.directory, "evidence.json"))).toBe(false);
  } finally { rmSync(row.root, { recursive: true, force: true }); }
});

test("evidence compiler materializes a linked installed package into regular fixture files", () => {
  const row = setup();
  try {
    const source = join(row.root, "work/compiler-source"), physical = join(source, "packages/typescript");
    text(join(physical, "package.json"), JSON.stringify({ name: "typescript", version: "5.9.3" }));
    text(join(physical, "bin/tsc"), "// synthetic compiler, never executed\n");
    mkdirSync(join(source, "node_modules"), { recursive: true }); symlinkSync(physical, join(source, "node_modules/typescript"), "junction");
    const compiler = materializeEvidenceCompiler(source, join(row.root, "work/compiler-consumer"), "client-sdk");
    expect(readFileSync(compiler, "utf8")).toBe(readFileSync(join(physical, "bin/tsc"), "utf8"));
    expect(compiler).toContain(".evidence-toolchain");
  } finally { rmSync(row.root, { recursive: true, force: true }); }
});

test.each([
  { operation: "read", code: "EACCES", rejected: true },
  { operation: "stat", code: "EACCES", rejected: true },
  { operation: "read", code: "ENOENT", rejected: false },
  { operation: "stat", code: "ENOENT", rejected: false },
  { operation: "read", code: "ENOTDIR", rejected: false },
])("ancestor inventory $operation failure $code rejects=$rejected", async ({ operation, code, rejected }) => {
  const row = setup();
  try {
    const capture = await ExternalSdkEvidenceCapture.start(row.root, row.out, row.directory);
    const failure = Object.assign(new Error("synthetic ancestor " + operation + " " + code), { code });
    const fault = operation === "read"
      ? spyOn(fs, "readdirSync").mockImplementationOnce(() => { throw failure; })
      : spyOn(fs, "statSync").mockImplementationOnce(() => { throw failure; });
    try {
      const inventory = join(row.directory, "fallback-inventory.json");
      if (rejected) {
        expect(() => capture.fallbackBarrier(join(row.root, "work"))).toThrow(failure);
        expect(existsSync(inventory)).toBe(false);
      } else {
        expect(capture.fallbackBarrier(join(row.root, "work"))).not.toContain("synthetic-fallback-input");
        expect(existsSync(inventory)).toBe(true);
      }
    } finally { fault.mockRestore(); }
  } finally { rmSync(row.root, { recursive: true, force: true }); }
});

test("capture rejects coordinated removal from retained barrier and blocked inventory", async () => {
  const row = setup();
  try {
    const capture = await ExternalSdkEvidenceCapture.start(row.root, row.out, row.directory);
    const names = stageBarrier(capture, row);
    expect(names).toContain("synthetic-fallback-input");
    rmSync(join(row.root, "work/node_modules/synthetic-fallback-input"), { recursive: true });
    const blocked = names.filter(name => name !== "synthetic-fallback-input" && name !== "@" + HARNESS_NAME + "/client-sdk");
    const fixture = join(row.root, "work/client-sdk"), sdk = join(fixture, "node_modules/@" + HARNESS_NAME + "/client-sdk");
    expect(() => capture.register("client-sdk", fixture, sdk, join(row.out, "sdks/client-sdk"), row.exports, row.sdks["client-sdk"]!.files, blocked)).toThrow("Retained barrier differs from original ancestor inventory");
    expect(existsSync(join(row.directory, "evidence.json"))).toBe(false);
  } finally { rmSync(row.root, { recursive: true, force: true }); }
});

test("matching staged and release changes cannot replace the original manifest digest", async () => {
  const row = setup();
  try {
    const fixture = join(row.root, "work/client-sdk"), sdk = join(fixture, `node_modules/@${HARNESS_NAME}/client-sdk`);
    const release = join(row.out, "sdks/client-sdk");
    text(join(sdk, "index.js"), "same changed bytes\n"); text(join(release, "index.js"), "same changed bytes\n");
    const capture = await ExternalSdkEvidenceCapture.start(row.root, row.out, row.directory);
    const names = stageBarrier(capture, row).filter(name => name !== `@${HARNESS_NAME}/client-sdk`);
    expect(() => capture.register("client-sdk", fixture, sdk, release, row.exports, row.sdks["client-sdk"]!.files, names)).toThrow("original manifest digest");
    expect(existsSync(join(row.directory, "evidence.json"))).toBe(false);
  } finally { rmSync(row.root, { recursive: true, force: true }); }
});
