import { isBuiltin } from "node:module";
import { realpathSync } from "node:fs";
import { posix, relative, resolve, sep } from "node:path";

import { moduleReferences } from "./Scan";
import type { Diagnostic } from "./Types";

/**
 * Release-time artifact checks.
 *
 * `lintPlugin` (Plugin.ts) and `lintManifest` (Manifest.ts) lint the plugin's
 * source and manifest before bundling. This module owns the checks that need
 * the build itself: the files the bundler actually loaded, the JS it emitted,
 * the exported types/default targets, the singleton runtime guarantee, and the
 * runtime name/capabilities of each mounted entry.
 *
 * Every check is a pure function of the data it is given (plus, for the build
 * input and export checks, the real paths of the files on disk). Nothing here
 * runs a bundler or imports code: the release script captures the inputs and
 * reads the emitted code, then calls these functions and fails on any
 * diagnostic. That keeps the checks reusable from the engine release tooling,
 * a standalone plugin CI job and table-driven tests.
 *
 * Rule ids emitted here:
 *
 * | rule                        | rejects                                                             |
 * | --------------------------- | ------------------------------------------------------------------- |
 * | `artifact-build-input`      | a file the bundler loaded resolves outside the plugin root          |
 * | `artifact-emitted-import`   | the emitted JS imports anything but the SDK peer and node/bun builtins |
 * | `artifact-singleton`        | the emitted JS ships a second SDK or Cordis runtime                 |
 * | `artifact-export-target`    | a missing, escaping, wildcard or non-declaration export target      |
 * | `artifact-runtime-entry`    | a runtime entry name/capabilities differ from the manifest          |
 * | `artifact-capabilities-union` | the union of entry capabilities differs from the package manifest |
 *
 * `file` is always a forward-slash path relative to the plugin package root
 * (the release script passes `entry.outFile`, `System.js`, and so on), `line`
 * is 1-based (1 when the diagnostic names an artifact rather than a line in
 * one), `owner` is the resolved package name of the plugin under check, and
 * `specifier` is the module specifier or export target involved.
 */

import { SDK_PACKAGE, CORDIS_PACKAGE } from "./Names";
export { SDK_PACKAGE, CORDIS_PACKAGE };

const diagnostic = (
  rule: string,
  file: string,
  line: number,
  specifier: string,
  owner: string,
  fix: string,
  form?: string,
): Diagnostic => ({ rule, file, line, specifier, owner, fix, ...(form === undefined ? {} : { form }) });

/** Forward-slash, package-root-relative rendering of a machine path. */
export function packageRelative(root: string, file: string): string {
  const result = relative(resolve(root), file).replaceAll("\\", "/");
  return result === "" ? "." : result;
}

const caseFold = (text: string): string => (process.platform === "win32" ? text.toLowerCase() : text);

function realpathOf(file: string): string | null {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

function isWithin(rootReal: string, fileReal: string): boolean {
  const root = caseFold(rootReal);
  const file = caseFold(fileReal);
  return file === root || file.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

export type ModuleRef = { readonly specifier: string; readonly line: number };

export function moduleRefs(text: string): ModuleRef[] {
  return moduleReferences(text).map(({specifier, line}) => ({specifier, line}));
}

export function moduleSpecifiers(text: string): string[] {
  return moduleRefs(text).map((ref) => ref.specifier);
}

/** The bundled entry may import the SDK (and node:/bun: builtins) and nothing else. */
export function forbiddenImports(text: string, sdkPackage: string = SDK_PACKAGE): string[] {
  const problems: string[] = [];
  for (const spec of moduleSpecifiers(text)) {
    if (isBuiltin(spec) || spec === "bun:sqlite") continue;
    if (spec === sdkPackage) continue;
    if (spec.startsWith("../")) {
      problems.push(`resolves an ancestor ${spec}`);
      continue;
    }
    if (spec.startsWith("@agent-harness/")) {
      problems.push(`reaches another package ${spec}`);
      continue;
    }
    problems.push(`imports ${spec}`);
  }
  return problems;
}

/** The package-root-relative target of a `./…` specifier imported from `file` (both forward-slash paths). */
export function relativeTarget(file: string, specifier: string): string {
  const dir = posix.dirname(file);
  return posix.normalize(posix.join(dir, specifier));
}

/**
 * Emitted-JS self-containment: a shipped module may import the SDK peer,
 * node:/bun: builtins, a declared runtime dependency (externalized, never
 * inlined) and other modules the package ships (the shared chunks of a
 * multi-entry plugin), and nothing else. Ancestor escapes, engine packages,
 * Cordis and undeclared bare imports are still rejected.
 */
export function emittedJsDiagnostics(
  file: string,
  text: string,
  options: {
    readonly sdkPackage?: string;
    readonly owner?: string;
    readonly allowedImports?: ReadonlySet<string>;
    readonly shipped?: ReadonlySet<string>;
  } = {},
): Diagnostic[] {
  const sdkPackage = options.sdkPackage ?? SDK_PACKAGE;
  const owner = options.owner ?? "";
  const allowed = options.allowedImports ?? new Set<string>();
  const shipped = options.shipped;
  const out: Diagnostic[] = [];
  for (const ref of moduleRefs(text)) {
    const spec = ref.specifier;
    if (isBuiltin(spec) || spec === "bun:sqlite" || spec === sdkPackage) continue;
    const fix = `bundle only imports "${sdkPackage}", declared dependencies and node:/bun: builtins; remove or externalize "${spec}"`;
    if (spec.startsWith("../") && (shipped === undefined || !shipped.has(relativeTarget(file, spec)) || relativeTarget(file, spec).startsWith("../"))) {
      out.push(diagnostic("artifact-emitted-import", file, ref.line, spec, owner, `${fix} (resolves an ancestor)`, "import"));
    } else if (spec.startsWith("@agent-harness/")) {
      out.push(diagnostic("artifact-emitted-import", file, ref.line, spec, owner, `${fix} (reaches another package)`, "import"));
    } else if (spec.startsWith("./") || spec.startsWith("../")) {
      // A shared chunk the package ships. It must name a file in the archive.
      if (shipped !== undefined && !shipped.has(relativeTarget(file, spec))) {
        out.push(
          diagnostic("artifact-emitted-import", file, ref.line, spec, owner, `the import "${spec}" is not a file the package ships`, "import"),
        );
      }
    } else if (spec !== CORDIS_PACKAGE && !spec.startsWith(CORDIS_PACKAGE + "/") &&
      [...allowed].some(dep => spec === dep || (spec.startsWith(dep + "/") &&
        spec.slice(dep.length + 1).split("/").every(part => /^[\w@-][\w@.-]*$/.test(part))))) {
      // A declared third-party dependency, externalized rather than inlined.
      continue;
    } else {
      out.push(diagnostic("artifact-emitted-import", file, ref.line, spec, owner, `${fix} (undeclared dependency)`, "import"));
    }
  }
  return out;
}

/** Check the entire emitted dependency closure of browser-facing TSX exports. */
export function browserModuleDiagnostics(modules: ReadonlyMap<string, string>, roots: readonly string[], owner = ""): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = modules.get(file);
    if (text === undefined) {
      out.push(diagnostic("artifact-browser-import", file, 1, file, owner, "ship every module reachable by the browser UI"));
      continue;
    }
    for (const ref of moduleRefs(text)) {
      if (ref.specifier.startsWith("./") || ref.specifier.startsWith("../")) {
        pending.push(relativeTarget(file, ref.specifier));
      } else if (isBuiltin(ref.specifier) || /^(?:node|bun):/.test(ref.specifier) || ref.specifier.startsWith("@agent-harness/") || ref.specifier === "") {
        out.push(diagnostic("artifact-browser-import", file, ref.line, ref.specifier, owner, "browser UI must use browser-safe dependencies and type-only SDK imports"));
      }
    }
  }
  return out;
}

function isEnginePackage(specifier: string, sdkPackage: string): boolean {
  return specifier.startsWith("@agent-harness/") && specifier !== sdkPackage && !specifier.startsWith(`${sdkPackage}/`);
}

/**
 * Singleton: the host owns one SDK/Cordis runtime. A plugin entry must import
 * it through the SDK peer and must never ship its own Cordis or an inlined
 * engine package (which would duplicate the runtime surface).
 */
export function singletonDiagnostics(
  file: string,
  text: string,
  options: { readonly sdkPackage?: string; readonly cordisPackage?: string; readonly owner?: string } = {},
): Diagnostic[] {
  const sdkPackage = options.sdkPackage ?? SDK_PACKAGE;
  const cordisPackage = options.cordisPackage ?? CORDIS_PACKAGE;
  const owner = options.owner ?? "";
  const out: Diagnostic[] = [];
  for (const ref of moduleRefs(text)) {
    const spec = ref.specifier;
    if (spec === cordisPackage || spec.startsWith(`${cordisPackage}/`)) {
      out.push(
        diagnostic(
          "artifact-singleton",
          file,
          ref.line,
          spec,
          owner,
          `import Cordis only through the "${sdkPackage}" peer; the host owns the one Cordis runtime`,
          "import",
        ),
      );
    } else if (isEnginePackage(spec, sdkPackage)) {
      out.push(
        diagnostic(
          "artifact-singleton",
          file,
          ref.line,
          spec,
          owner,
          `do not inline engine packages; import them only through the "${sdkPackage}" peer`,
          "import",
        ),
      );
    }
  }
  return out;
}

export type ExportTarget = {
  /** The public export key, `"."` or `"./System"`. */
  readonly key: string;
  /** The `types` condition target, e.g. `"./src/System.ts"`. */
  readonly types: string;
  /** The `default` (runtime) condition target, e.g. `"./System.js"`. */
  readonly default: string;
};

const TYPE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts"];

const targetPath = (file: string): string => (file.startsWith("./") ? file.slice(2) : file);

/**
 * Exported types/default targets: each target must be a plain `"./..."` path,
 * name a file the package actually ships (`shippedFiles` is the forward-slash
 * path of every archive member relative to the package root), and (for `types`)
 * name a TypeScript declaration or source file rather than a runtime file.
 * Wildcard/private subpaths are rejected.
 */
export function exportTargetDiagnostics(
  targets: readonly ExportTarget[],
  shippedFiles: ReadonlySet<string>,
  owner: string = "",
): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const target of targets) {
    if (target.key.includes("*")) {
      out.push(
        diagnostic(
          "artifact-export-target",
          "package.json",
          1,
          target.key,
          owner,
          "remove the private wildcard export; publish only explicit named entries",
          "exports",
        ),
      );
    }
    for (const [kind, file] of [["types", target.types], ["default", target.default]] as const) {
      if (!file.startsWith("./") || file.includes("*") || file.includes("\\") || file.split("/").includes("..")) {
        out.push(
          diagnostic("artifact-export-target", file, 1, target.key, owner, `the "${kind}" target must be a plain "./..." path inside the package`, "exports"),
        );
        continue;
      }
      if (kind === "types" && !TYPE_EXTENSIONS.some((ext) => file.endsWith(ext))) {
        out.push(
          diagnostic("artifact-export-target", file, 1, target.key, owner, `the "types" target must name a TypeScript declaration or source file`, "exports"),
        );
        continue;
      }
      if (!shippedFiles.has(targetPath(file))) {
        out.push(diagnostic("artifact-export-target", file, 1, target.key, owner, `the "${kind}" target is not a shipped file`, "exports"));
      }
    }
  }
  return out;
}

export type RuntimeEntry = {
  /** The package export subpath, e.g. `"System"`. */
  readonly key: string;
  /** The relative artifact file, e.g. `"System.js"`. */
  readonly file: string;
  /** The name the manifest selector resolved for this entry. */
  readonly expectedName: string;
  /** The capabilities the manifest selector resolved for this entry. */
  readonly expectedCapabilities: readonly string[];
  /** The name the bundled code's `definePlugin` declared. */
  readonly actualName: string;
  /** The capabilities the bundled code's `definePlugin` declared. */
  readonly actualCapabilities: readonly string[];
};

/**
 * Runtime entries: the code the host would mount must match the manifest the
 * selector resolved (name and capabilities), or a mismatch would surface only
 * at boot time.
 */
export function runtimeEntryDiagnostics(entries: readonly RuntimeEntry[], owner: string = ""): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const entry of entries) {
    if (entry.actualName !== entry.expectedName) {
      out.push(
        diagnostic(
          "artifact-runtime-entry",
          entry.file,
          1,
          entry.key,
          owner,
          `entry "${entry.key}" runtime name "${entry.actualName}" does not match the manifest name "${entry.expectedName}"`,
          "entry",
        ),
      );
    }
    const declared = [...entry.expectedCapabilities].sort();
    const coded = [...entry.actualCapabilities].sort();
    if (JSON.stringify(declared) !== JSON.stringify(coded)) {
      out.push(
        diagnostic(
          "artifact-runtime-entry",
          entry.file,
          1,
          entry.key,
          owner,
          `entry "${entry.key}" runtime capabilities ${JSON.stringify(entry.actualCapabilities)} do not match the manifest ${JSON.stringify(entry.expectedCapabilities)}`,
          "entry",
        ),
      );
    }
  }
  return out;
}

/**
 * Capability union: the package manifest's top-level `capabilities` must equal
 * the union of the capabilities every mounted entry declares, so the kernel's
 * static capability list agrees with the entries it loads.
 */
export function capabilitiesUnionDiagnostics(
  manifestCapabilities: readonly string[],
  entries: readonly RuntimeEntry[],
  owner: string = "",
): Diagnostic[] {
  const union = [...new Set(entries.flatMap((entry) => entry.expectedCapabilities))].sort();
  const declared = [...manifestCapabilities].sort();
  if (JSON.stringify(union) !== JSON.stringify(declared)) {
    return [
      diagnostic(
        "artifact-capabilities-union",
        entries[0]?.file ?? "package.json",
        1,
        "capabilities",
        owner,
        `the union of entry capabilities ${JSON.stringify(union)} does not match the package manifest ${JSON.stringify(declared)}`,
        "capabilities",
      ),
    ];
  }
  return [];
}

/**
 * Build-input graph containment: every file the bundler loaded must resolve
 * (through symlinks) inside the plugin root. A sibling or engine file in the
 * graph means the release inlined source it must not ship. Missing inputs also fail verification.
 */
export function buildInputDiagnostics(root: string, inputs: readonly string[], owner: string = ""): Diagnostic[] {
  const out: Diagnostic[] = [];
  const rootReal = realpathOf(root);
  for (const input of inputs) {
    const inputReal = realpathOf(input);
    if (inputReal === null || rootReal === null || !isWithin(rootReal, inputReal)) {
      const file = packageRelative(root, input);
      out.push(
        diagnostic(
          "artifact-build-input",
          file,
          1,
          file,
          owner,
          "keep the bundle inside the plugin root; the build pulled in a file outside it",
          "input",
        ),
      );
    }
  }
  return out;
}
