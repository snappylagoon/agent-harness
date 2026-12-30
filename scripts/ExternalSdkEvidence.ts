import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { bindFile, readSourceSnapshot } from "./golden/Provenance";
import type { SourceSnapshot } from "./golden/Provenance";
import type { ExternalSdkKind, ExternalSdkReport } from "./VerifyExternalSdks";

const kinds: readonly ExternalSdkKind[] = ["client-sdk", "plugin-sdk", "ui-sdk"];
type Binding = ReturnType<typeof bindFile>;
export const externalSdkCommandIds = {
  "client-sdk": ["resolve", "types:client-sdk:bundler", "types:client-sdk:nodenext", "example:client:types", "example:client:run", "bundle", "browser:client-sdk:run"],
  "plugin-sdk": ["resolve", "types:plugin-sdk", "runtime:plugin-sdk", "example:plugin:types", "example:plugin:test"],
  "ui-sdk": ["resolve", "types:ui-sdk", "bundle", "browser:ui-sdk:run", "example:ui-plugin:build", "example:ui-plugin:run"],
} as const;
type CompilerRun = { id: string; command: Binding; files: Record<string, Binding> };
type BundleRun = { command: Binding; metadata: Binding; inputs: Record<string, Binding>; output: Binding };
type Consumer = {
  fixture: string; sdk: string; release: string; exports: unknown; blockedResolution: readonly string[]; fallbackBarrier: Binding;
  files: Record<string, Binding>; releaseFiles: Record<string, Binding>;
  manifestFiles: Record<string, { sha256: string; size: number }>;
  publicResolutions: Record<string, Binding>; typechecks: CompilerRun[]; bundleRuns: BundleRun[];
  typecheckInputs: Record<string, Binding>; bundleInputs: Record<string, Binding>; bundles: Binding[];
};
export type ExternalSdkEvidence = {
  schemaVersion: 1; producer: "external-sdks@1"; status: "passed";
  source: { before: string | null; after: string | null; cleanBefore: boolean; cleanAfter: boolean };
  compatibility: Binding; verificationReport: Binding; verifier: Binding[];
  consumers: Partial<Record<ExternalSdkKind, Consumer>>;
  commands: { kind: ExternalSdkKind; id: string; inputs: Binding[]; exitCode: number | null; timedOut: boolean; log: Binding }[];
  checksLog: Binding; bunVersion: string;
};

/** Validation of captured facts only. Synthetic fixtures are not acceptance evidence. */
export function requireExternalSdkEvidence(value: ExternalSdkEvidence): void {
  assert.equal(value.schemaVersion, 1);
  assert.equal(value.producer, "external-sdks@1");
  assert.equal(value.status, "passed");
  assert.ok(value.bunVersion && value.bunVersion !== "unknown", "Missing actual Bun version");
  assert.match(value.source.before ?? "", /^[a-f0-9]{40}$/);
  assert.equal(value.source.after, value.source.before, "Harness revision changed");
  assert.equal(value.source.cleanBefore, true, "Dirty source before verification");
  assert.equal(value.source.cleanAfter, true, "Dirty source after verification");
  assert.deepEqual(Object.keys(value.consumers).sort(), [...kinds].sort(), "Incomplete consumer inventory");
  for (const kind of kinds) {
    const consumer = value.consumers[kind];
    assert.ok(consumer, `Missing consumer: ${kind}`);
    assert.ok(Object.keys(consumer.files).length && Object.keys(consumer.publicResolutions).length, `Missing SDK/export inputs: ${kind}`);
    assert.ok(consumer.files["package.json"], "Missing actual consumed SDK manifest");
    assert.ok(Array.isArray(consumer.blockedResolution) && consumer.blockedResolution.every(value => typeof value === "string"), "Missing original blocked resolution inventory");
    assert.deepEqual(consumer.blockedResolution, [...new Set(consumer.blockedResolution)].sort(), "Blocked resolution inventory must be sorted and unique");
    assert.ok(consumer.exports && typeof consumer.exports === "object" && !Array.isArray(consumer.exports), "Missing actual exports");
    const expected = Object.keys(consumer.exports).map(key => "@agent-harness/" + kind + (key === "." ? "" : key.slice(1))).sort();
    assert.deepEqual(Object.keys(consumer.publicResolutions).sort(), expected, "Public export resolution set differs");
    assert.ok(Object.keys(consumer.typecheckInputs).length, `No compiler SDK input listing: ${kind}`);
    if (kind !== "plugin-sdk") assert.ok(Object.keys(consumer.bundleInputs).length && consumer.bundles.length, `No bundle SDK inputs: ${kind}`);
    const commands = value.commands.filter(command => command.kind === kind);
    assert.deepEqual(commands.map(command => command.id).sort(), [...externalSdkCommandIds[kind]].sort(), `Incomplete/duplicate command inventory: ${kind}`);
    assert.deepEqual(Object.keys(consumer.files).sort(), Object.keys(consumer.manifestFiles).sort(), "Staged inventory differs from original manifest");
    assert.deepEqual(Object.keys(consumer.releaseFiles).sort(), Object.keys(consumer.manifestFiles).sort(), "Release inventory differs from original manifest");
    for (const [file, entry] of Object.entries(consumer.manifestFiles)) for (const binding of [consumer.files[file]!, consumer.releaseFiles[file]!]) {
      assert.equal(binding.sha256, entry.sha256, "Original manifest digest differs");
      assert.equal(binding.bytes, entry.size, "Original manifest size differs");
    }
    const typeIds = externalSdkCommandIds[kind].filter(id => id.startsWith("types:") || id.endsWith(":types"));
    assert.deepEqual(consumer.typechecks.map(run => run.id).sort(), [...typeIds].sort(), "Incomplete/duplicate semantic typecheck inventory");
    const measuredTypes: Record<string, Binding> = {};
    for (const run of consumer.typechecks) {
      assert.deepEqual(run.command, commands.find(command => command.id === run.id)?.log, "Compiler command binding differs");
      assert.ok(Object.keys(run.files).length, "Missing original compiler files");
      for (const binding of Object.values(run.files)) if (within(consumer.sdk, binding.path)) measuredTypes[relative(consumer.fixture, binding.path).split(sep).join("/")] = binding;
    }
    assert.deepEqual(consumer.typecheckInputs, measuredTypes, "Compiler SDK input projection differs");
    const measuredBundle: Record<string, Binding> = {};
    assert.equal(consumer.bundleRuns.length, kind === "plugin-sdk" ? 0 : 1, "Incomplete/duplicate bundle inventory");
    for (const run of consumer.bundleRuns) {
      assert.deepEqual(run.command, commands.find(command => command.id === "bundle")?.log, "Bundle command binding differs");
      for (const binding of Object.values(run.inputs)) if (within(consumer.sdk, binding.path)) measuredBundle[relative(consumer.fixture, binding.path).split(sep).join("/")] = binding;
    }
    assert.deepEqual(consumer.bundleInputs, measuredBundle, "Bundle SDK input projection differs");
    assert.deepEqual(consumer.bundles, consumer.bundleRuns.map(run => run.output), "Bundle output inventory differs");
    for (const input of [...Object.values(consumer.publicResolutions), ...Object.values(consumer.typecheckInputs), ...Object.values(consumer.bundleInputs)]) {
      const file = consumer.files[relative(consumer.sdk, input.path).split(sep).join("/")];
      assert.ok(file && file.sha256 === input.sha256 && file.bytes === input.bytes, `Consumed SDK file differs: ${input.path}`);
    }
  }
  for (const command of value.commands) {
    assert.ok(kinds.includes(command.kind), "Unknown consumer command family");
    assert.ok(command.exitCode === 0 && !command.timedOut, "Failed/timed-out consumer command");
  }
  const bindings = [value.compatibility, value.verificationReport, ...value.verifier, value.checksLog,
    ...value.commands.flatMap(command => [command.log, ...command.inputs]), ...Object.values(value.consumers).flatMap(consumer => [
      consumer.fallbackBarrier, ...Object.values(consumer.files), ...Object.values(consumer.releaseFiles), ...Object.values(consumer.publicResolutions),
      ...consumer.typechecks.flatMap(run => [run.command, ...Object.values(run.files)]),
      ...consumer.bundleRuns.flatMap(run => [run.command, run.metadata, run.output, ...Object.values(run.inputs)]),
      ...Object.values(consumer.typecheckInputs), ...Object.values(consumer.bundleInputs), ...consumer.bundles,
    ])];
  for (const binding of bindings) {
    assert.ok(isAbsolute(binding.path), "Evidence requires actual absolute paths");
    assert.match(binding.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(binding.bytes) && binding.bytes > 0, "Empty/malformed file binding");
  }
}

/** Package names visible from ancestor node_modules directories; shadowing them stops implicit fallback. */
export function ancestorNodeModulePackages(stageRoot: string): string[] {
  const names = new Set<string>();
  // The stage is new; retained shadow packages must never become authoritative inputs.
  let dir = dirname(resolve(stageRoot));
  for (;;) {
    const nodeModules = join(dir, "node_modules");
    try {
      for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const full = join(nodeModules, entry.name);
        try {
          if (!statSync(full).isDirectory()) continue;
        } catch (error) {
          if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          continue;
        }
        if (entry.name.startsWith("@")) {
          for (const child of readdirSync(full, { withFileTypes: true })) {
            if (child.name.startsWith(".")) continue;
            const childFull = join(full, child.name);
            if (existsSync(join(childFull, "package.json"))) names.add(`${entry.name}/${child.name}`);
          }
        } else if (existsSync(join(full, "package.json"))) {
          names.add(entry.name);
        }
      }
    } catch (error) {
      // Missing optional ancestor directories are normal; unreadable ones invalidate the inventory.
      if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return [...names].sort();
}

/** Derive completeness from the original measured inventory and retained files. */
export function requireSdkBlockedInventory(fixture: string, captured: readonly string[], original: Binding): void {
  assert.ok(original, "Missing original fallback inventory binding");
  assert.deepEqual(capturedFile(original.path), original, "Original fallback inventory changed");
  const inventory = JSON.parse(readFileSync(original.path, "utf8"));
  assert.equal(inventory.stageRoot, dirname(sdkEvidencePath(fixture)), "Original fallback stage differs");
  assert.ok(Array.isArray(inventory.names) && inventory.names.every((name: unknown) => typeof name === "string"), "Malformed original fallback inventory");
  assert.deepEqual(inventory.names, [...new Set(inventory.names)].sort(), "Original fallback inventory must be sorted and unique");
  function packages(directory: string, barrier: boolean): string[] {
    sdkEvidencePath(directory);
    const names: string[] = [];
    function packageAt(name: string): void {
      const path = join(directory, ...name.split("/"), "package.json");
      const manifest = JSON.parse(readFileSync(capturedFile(path).path, "utf8"));
      assert.equal(manifest.name, name, "Retained package name differs");
      if (barrier) assert.deepEqual(manifest, { name, version: "0.0.0", type: "module", exports: {} }, "Invalid retained fallback barrier package");
      names.push(name);
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = sdkEvidencePath(join(directory, entry.name));
      assert.ok(lstatSync(path).isDirectory(), "Retained package entry must be a directory");
      if (entry.name.startsWith("@")) {
        for (const child of readdirSync(path)) {
          if (!child.startsWith(".")) packageAt(entry.name + "/" + child);
        }
      } else packageAt(entry.name);
    }
    return names.sort();
  }
  const barrier = packages(join(dirname(sdkEvidencePath(fixture)), "node_modules"), true);
  assert.ok(barrier.length && barrier.some(name => name.startsWith("@agent-harness/")), "Missing retained workspace fallback barrier");
  assert.deepEqual(barrier, inventory.names, "Retained barrier differs from original ancestor inventory");
  const installed = new Set(packages(join(fixture, "node_modules"), false));
  assert.deepEqual(captured, barrier.filter(name => !installed.has(name)), "Blocked resolution inventory differs from retained barrier and installed fixture packages");
}

/** Inspect the physical ancestor chain before reads or creation, including dangling links. */
export function sdkEvidencePath(path: string, missing = false): string {
  assert.ok(isAbsolute(path) && !path.replaceAll(String.fromCharCode(92), "/").split("/").includes(".."), "Unsafe evidence path");
  const target = resolve(path), root = parse(target).root, parts = relative(root, target).split(sep).filter(Boolean);
  assert.ok(parts.every(part => !/^\.env(?:\..*)?$|^\.ssh$|\.(?:pem|key)$|^tokens?$/i.test(part)), "Credential evidence path");
  let current = root, absent = false;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    if (absent) continue;
    try {
      const stat = lstatSync(current);
      assert.ok(!stat.isSymbolicLink(), "Linked evidence ancestor refused");
      if (index < parts.length - 1) assert.ok(stat.isDirectory(), "Evidence parent is not a directory");
    } catch (error) {
      if (!missing || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      absent = true;
    }
  }
  return target;
}
export function capturedFile(path: string): Binding {
  sdkEvidencePath(path);
  const before = lstatSync(path);
  assert.ok(before.isFile() && before.nlink === 1, "Non-file/hardlinked evidence refused");
  const binding = bindFile(path), after = lstatSync(sdkEvidencePath(path));
  assert.ok(before.ino === after.ino && before.dev === after.dev && before.mtimeMs === after.mtimeMs && before.size === after.size && after.nlink === 1, "Evidence changed during capture");
  return binding;
}
function within(root: string, file: string): boolean {
  const part = relative(root, file);
  return part === "" || (part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part));
}

export class ExternalSdkEvidenceCapture {
  private readonly consumers: ExternalSdkEvidence["consumers"] = {};
  private readonly commands: ExternalSdkEvidence["commands"] = [];
  private readonly lines: string[] = [];
  private barrier: { stageRoot: string; inventory: Binding } | undefined;
  private readonly compatibility: Binding;
  private readonly verifier: Binding[];
  private constructor(private readonly root: string, readonly directory: string, private readonly before: SourceSnapshot, out: string) {
    this.compatibility = capturedFile(join(out, "manifests", "compatibility.json"));
    this.verifier = [capturedFile(join(root, "scripts", "VerifyExternalSdks.ts")), capturedFile(join(root, "scripts", "ExternalSdkEvidence.ts")), capturedFile(join(root, "scripts", "golden", "Provenance.ts"))];
    sdkEvidencePath(directory, true);
    mkdirSync(directory, { recursive: false });
    mkdirSync(join(directory, "logs"));
  }
  static async start(root: string, out: string, directory: string): Promise<ExternalSdkEvidenceCapture> {
    root = sdkEvidencePath(root); out = sdkEvidencePath(out); directory = sdkEvidencePath(directory, true);
    assert.ok(!existsSync(directory), "Evidence directory must be fresh");
    assert.ok(!within(root, directory) || within(join(root, "work"), directory) && directory !== join(root, "work"), "Evidence belongs under ignored work/ or outside the checkout");
    const before = await readSourceSnapshot(root);
    assert.ok(before.clean && before.revision, "Evidence requires clean Harness source before verification");
    mkdirSync(dirname(directory), { recursive: true });
    sdkEvidencePath(dirname(directory));
    return new ExternalSdkEvidenceCapture(root, directory, before, out);
  }
  /** Measure authoritative ancestor inputs before any shadow packages are created. */
  fallbackBarrier(stageRoot: string): string[] {
    assert.ok(!this.barrier && !Object.keys(this.consumers).length, "Fallback inventory already captured");
    stageRoot = sdkEvidencePath(stageRoot);
    assert.ok(!existsSync(join(stageRoot, "node_modules")), "Capture ancestor inventory before barrier creation");
    const names = ancestorNodeModulePackages(stageRoot);
    assert.ok(names.length && names.some(name => name.startsWith("@agent-harness/")), "Missing ancestor workspace package inventory");
    const path = sdkEvidencePath(join(this.directory, "fallback-inventory.json"), true);
    writeFileSync(path, JSON.stringify({ stageRoot, names }, null, 2) + String.fromCharCode(10), { flag: "wx" });
    this.barrier = { stageRoot, inventory: capturedFile(path) };
    return names;
  }
  line(text: string): void { this.lines.push(text); }
  register(kind: ExternalSdkKind, fixture: string, sdk: string, release: string, exports: unknown, manifestFiles: Record<string, { readonly sha256?: unknown; readonly size?: unknown }>, blockedResolution: readonly string[] = []): void {
    assert.ok(!this.consumers[kind], "Duplicate consumer registration");
    assert.ok(this.barrier && this.barrier.stageRoot === dirname(resolve(fixture)), "Missing original stage inventory");
    requireSdkBlockedInventory(fixture, blockedResolution, this.barrier.inventory);
    const manifest = JSON.parse(readFileSync(sdkEvidencePath(this.compatibility.path), "utf8"));
    assert.deepEqual(manifest.sdks[kind].files, manifestFiles, "Original manifest file table differs");
    const files: Record<string, Binding> = {}, releaseFiles: Record<string, Binding> = {};
    for (const [file, entry] of Object.entries(manifestFiles)) {
      assert.ok(file && !isAbsolute(file) && !file.includes("\\") && file.split("/").every(part => part && part !== "." && part !== ".."), "Escaping SDK file");
      assert.ok(typeof entry.sha256 === "string" && /^[a-f0-9]{64}$/.test(entry.sha256) && Number.isSafeInteger(entry.size) && Number(entry.size) > 0, "Invalid original manifest entry");
      const staged = capturedFile(join(sdk, file)), original = capturedFile(join(release, file));
      for (const binding of [staged, original]) {
        assert.equal(binding.sha256, entry.sha256, "SDK bytes differ from original manifest digest");
        assert.equal(binding.bytes, entry.size, "SDK size differs from original manifest");
      }
      files[file] = staged; releaseFiles[file] = original;
    }
    assert.deepEqual(JSON.parse(readFileSync(sdkEvidencePath(join(sdk, "package.json")), "utf8")).exports, exports, "Staged export contract differs");
    this.consumers[kind] = { fixture, sdk, release, exports, blockedResolution: [...blockedResolution], fallbackBarrier: this.barrier.inventory, files, releaseFiles, manifestFiles: structuredClone(manifestFiles) as Consumer["manifestFiles"],
      publicResolutions: {}, typecheckInputs: {}, typechecks: [], bundleInputs: {}, bundles: [], bundleRuns: [] };
  }
  inputs(fixture: string, args: readonly string[]): Binding[] {
    const paths = args.filter((arg, index) => !arg.startsWith("-") && args[index - 1] !== "-e" && args[index - 1] !== "--eval").map(arg => resolve(fixture, arg));
    if (args[0] && resolve(fixture, args[0]).endsWith(join("bin", "tsc"))) paths.push(join(dirname(dirname(resolve(fixture, args[0]))), "package.json"));
    return [...new Set(paths)].filter(path => { sdkEvidencePath(path, true); return existsSync(path) && lstatSync(path).isFile(); }).map(capturedFile);
  }
  command(fixture: string, id: string, args: readonly string[], inputs: Binding[], result: { status: number | null; stdout: string; stderr: string; timedOut: boolean }, startedAt: number, endedAt: number): void {
    const kind = kinds.find(kind => this.consumers[kind]?.fixture === fixture);
    assert.ok(kind && id && !this.commands.some(command => command.kind === kind && command.id === id), "Missing/duplicate isolated command ID");
    for (const binding of inputs) assert.deepEqual(capturedFile(binding.path), binding, "Command input changed during execution");
    const path = sdkEvidencePath(join(this.directory, "logs", String(this.commands.length + 1).padStart(3, "0") + ".json"), true);
    writeFileSync(path, JSON.stringify({ id, executable: process.execPath, cwd: fixture, args, inputs, startedAt, endedAt, ...result }, null, 2) + "\n", { flag: "wx" });
    this.commands.push({ kind, id, inputs, exitCode: result.status, timedOut: result.timedOut, log: capturedFile(path) });
  }
  resolution(kind: ExternalSdkKind, targets: Record<string, unknown>): void {
    const consumer = this.consumers[kind]!;
    for (const [specifier, path] of Object.entries(targets)) {
      assert.ok(typeof path === "string" && within(consumer.sdk, resolve(path)), "Public export resolved outside staged SDK");
      consumer.publicResolutions[specifier] = capturedFile(path);
    }
  }
  types(kind: ExternalSdkKind, id: string, listing: string): void {
    const consumer = this.consumers[kind]!, command = this.commands.find(command => command.kind === kind && command.id === id);
    assert.ok(command?.exitCode === 0 && !command.timedOut, "Compiler input listing must belong to the successful typecheck");
    const log = JSON.parse(readFileSync(sdkEvidencePath(command.log.path), "utf8"));
    assert.ok(log.args.includes("--listFiles") && !log.args.includes("--listFilesOnly") && log.stdout === listing && log.stderr.trim() === "", "Compiler inputs must come from the original semantic check");
    const inputs = listing.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => resolve(consumer.fixture, line));
    const files: Record<string, Binding> = {};
    for (const path of inputs) {
      files[path] = capturedFile(path);
      if (within(consumer.sdk, path)) consumer.typecheckInputs[relative(consumer.fixture, path).split(sep).join("/")] = files[path]!;
    }
    assert.ok(inputs.some(path => within(consumer.sdk, path)), "Compiler did not list any staged SDK declarations");
    consumer.typechecks.push({ id, command: command.log, files });
  }
  bundle(fixture: string, metadataPath: string, output: string): void {
    const kind = kinds.find(kind => this.consumers[kind]?.fixture === fixture);
    assert.ok(kind, "Bundle outside a registered consumer");
    const consumer = this.consumers[kind]!, command = this.commands.find(command => command.kind === kind && command.id === "bundle");
    assert.ok(command?.exitCode === 0 && !command.timedOut, "Missing successful bundle command");
    const metadata = capturedFile(metadataPath), value = JSON.parse(readFileSync(metadata.path, "utf8")) as { inputs?: Record<string, unknown> };
    assert.ok(value.inputs && Object.keys(value.inputs).length, "Bun did not return input metadata");
    const inputs: Record<string, Binding> = {};
    for (const name of Object.keys(value.inputs)) {
      const path = resolve(fixture, name); inputs[path] = capturedFile(path);
      if (within(consumer.sdk, path)) consumer.bundleInputs[relative(fixture, path).split(sep).join("/")] = inputs[path]!;
    }
    assert.ok(Object.keys(inputs).some(path => within(consumer.sdk, path)), "Bundle did not consume staged SDK bytes");
    const log = JSON.parse(readFileSync(sdkEvidencePath(command.log.path), "utf8"));
    assert.equal(log.stdout.trim().split(/\r?\n/).at(-1), output, "Bundle output differs from original command");
    assert.ok(log.args[0] === "-e" && typeof log.args[1] === "string" && log.args[1].includes(JSON.stringify(metadataPath)), "Bundle metadata path is absent from original invocation");
    const artifact = capturedFile(output);
    consumer.bundles.push(artifact); consumer.bundleRuns.push({ command: command.log, metadata, inputs, output: artifact });
  }
  failed(report: ExternalSdkReport): void {
    writeFileSync(sdkEvidencePath(join(this.directory, "failure.json"), true), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  }
  async finish(report: ExternalSdkReport): Promise<void> {
    const reportPath = sdkEvidencePath(join(this.directory, "verification.json"), true);
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    assert.ok(report.ok && report.summary.failed === 0 && report.checks.length > 0 && report.checks.every(check => check.ok), "SDK verification failed; no success evidence emitted");
    for (const consumer of Object.values(this.consumers)) {
      requireSdkBlockedInventory(consumer.fixture, consumer.blockedResolution, consumer.fallbackBarrier);
      for (const [file, binding] of Object.entries(consumer.files)) {
        assert.equal(capturedFile(binding.path).sha256, binding.sha256, "Consumed SDK changed during verification");
        assert.equal(capturedFile(join(consumer.release, file)).sha256, binding.sha256, "Selected release changed during verification");
      }
    }
    for (const binding of [this.compatibility, ...this.verifier, ...this.commands.map(command => command.log), ...Object.values(this.consumers).flatMap(consumer => consumer.bundles)]) assert.equal(capturedFile(binding.path).sha256, binding.sha256, "Manifest/verifier changed during verification");
    const checksPath = sdkEvidencePath(join(this.directory, "checks.log"), true);
    writeFileSync(checksPath, this.lines.join("\n") + "\n", { flag: "wx" });
    const after = await readSourceSnapshot(this.root);
    const evidence: ExternalSdkEvidence = {
      schemaVersion: 1, producer: "external-sdks@1", status: "passed",
      source: { before: this.before.revision, after: after.revision, cleanBefore: this.before.clean, cleanAfter: after.clean },
      compatibility: this.compatibility, verificationReport: capturedFile(reportPath), verifier: this.verifier,
      consumers: this.consumers, commands: this.commands, checksLog: capturedFile(checksPath), bunVersion: process.versions.bun ?? "unknown",
    };
    requireExternalSdkEvidence(evidence);
    assert.deepEqual(readdirSync(sdkEvidencePath(join(this.directory, "logs"))).sort(), this.commands.map(command => relative(join(this.directory, "logs"), command.log.path)).sort(), "Original command log inventory is incomplete");
    for (const command of evidence.commands) for (const binding of command.inputs) assert.deepEqual(capturedFile(binding.path), binding, "Original process input changed");
    for (const consumer of Object.values(evidence.consumers)) {
      requireSdkBlockedInventory(consumer.fixture, consumer.blockedResolution, consumer.fallbackBarrier);
      for (const binding of Object.values(consumer.releaseFiles)) assert.deepEqual(capturedFile(binding.path), binding, "Original release input changed");
      for (const run of consumer.typechecks) for (const binding of Object.values(run.files)) assert.deepEqual(capturedFile(binding.path), binding, "Original compiler input changed");
      for (const run of consumer.bundleRuns) for (const binding of [run.metadata, run.output, ...Object.values(run.inputs)]) assert.deepEqual(capturedFile(binding.path), binding, "Original bundle metadata/input changed");
    }
    writeFileSync(sdkEvidencePath(join(this.directory, "evidence.json"), true), JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" });
  }
}
