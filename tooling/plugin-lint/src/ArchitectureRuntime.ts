/**
 * Architecture policy: the browser-facing runtime graph stays free of Node/Bun
 * builtins and server-only workspace packages.
 *
 * The policy is pure: it receives the complete resolved edge list and returns
 * `Diagnostic[]` without reading the checkout or mutating the edges. It walks
 * runtime edges transitively from browser-facing client/UI SDK exports and
 * browser app source files. Type-only edges are ignored, cycles are visited
 * once, and Node/Bun build, test and CLI entrypoints are not browser roots.
 */

import { builtinModules } from "node:module";

import type { ArchitectureEdge, Diagnostic, WorkspacePackage } from "./Architecture";
import { ENGINE_SCOPE } from "./Names";

export const ARCHITECTURE_RUNTIME_RULE = "architecture-runtime-boundary";

type SdkKind = "client-sdk" | "ui-sdk";

const NODE_BUILTINS: ReadonlySet<string> = new Set(
  builtinModules.flatMap((name) => {
    const bare = name.startsWith("node:") ? name.slice(5) : name;
    return [bare, `node:${bare}`];
  }),
);

/** Workspace packages whose public surface is browser-safe (core has browser-safe entries and is checked transitively). */
const BROWSER_SAFE_LIBRARIES: ReadonlySet<string> = new Set(["core", "event-bus", "i18n", "openrouter", "protocol"]);

/** Workspace packages and apps that are server-only by identity. */
const SERVER_IDENTITIES: ReadonlySet<string> = new Set([
  "acp",
  "acp-agent",
  "agent",
  "api",
  "cli",
  "harnesses",
  "host",
  "kernel",
  "notifications",
  "playwright-runner",
  "plugin-lint",
  "plugin-sdk",
  "project-git",
  "script-runner",
  "sessions",
  "storage",
  "webhooks",
]);

/** External packages that are backend/runtime-only even though their manifest is outside the workspace. */
const SERVER_ONLY_EXTERNAL_PREFIXES: readonly string[] = [
  "@aws-sdk/client-bedrock-runtime",
  "@deepseek-ai/cordis",
  "@libsql/",
  "@mikro-orm/",
  "@modelcontextprotocol/sdk",
];

const SERVER_ONLY_EXTERNAL_PACKAGES: ReadonlySet<string> = new Set([
  "better-sqlite3",
  "embedded-postgres",
  "koffi",
  "kysely",
  "pg",
  "playwright",
  "playwright-core",
  "transcribe-cpp",
]);

/** Explicit exports of the browser-safe UI SDK entries (README: `.`, `./Factory`, `./Components`). */
const BROWSER_UI_SDK_EXPORTS: ReadonlySet<string> = new Set(["", "Factory", "Components"]);

/** Export names that are Node/Bun build, CLI or declaration tooling, never browser roots. */
const NODE_SDK_EXPORTS: ReadonlySet<string> = new Set(["Build", "BuildCli", "Declarations", "Template", "Members"]);

const toForward = (path: string): string => path.replaceAll("\\", "/");
const normalizeRepoPath = (path: string): string => toForward(path).replace(/^\.\//, "").replace(/\/+/g, "/");

function unscopedIdentity(name: string): string {
  if (name.startsWith("@")) {
    const slash = name.indexOf("/");
    if (slash > 0) {
      return name.slice(slash + 1);
    }
  }
  return name;
}

/** The identity of a workspace package name, or undefined for an unrelated package scope. */
function internalIdentityOf(name: string, workspaceNames?: ReadonlySet<string>): string | undefined {
  if (name.startsWith(ENGINE_SCOPE)) {
    return name.slice(ENGINE_SCOPE.length);
  }
  if (name.startsWith("storage-mikro-")) {
    return name;
  }
  if (workspaceNames?.has(name) === true) {
    return unscopedIdentity(name);
  }
  return undefined;
}

function packageIdentity(pkg: WorkspacePackage): string | undefined {
  if (pkg.name === "") {
    return pkg.folder;
  }
  if (pkg.name.startsWith("@")) {
    return pkg.name.startsWith(ENGINE_SCOPE) ? pkg.name.slice(ENGINE_SCOPE.length) : undefined;
  }
  return pkg.name;
}

function sdkKindOf(pkg: WorkspacePackage): SdkKind | null {
  const identity = packageIdentity(pkg);
  if (identity === undefined) {
    return null;
  }
  if (identity === "client-sdk" || identity.endsWith("-client-sdk")) {
    return "client-sdk";
  }
  if (identity === "ui-sdk" || identity.endsWith("-ui-sdk")) {
    return "ui-sdk";
  }
  return null;
}

function isBrowserApp(pkg: WorkspacePackage): boolean {
  const dir = normalizeRepoPath(pkg.dir);
  if (!dir.startsWith("apps/") && pkg.role !== "composition") {
    return false;
  }
  const identity = packageIdentity(pkg);
  return identity !== undefined && (identity === "app" || identity.endsWith("-app"));
}

function isServerOnlyPackage(pkg: WorkspacePackage): boolean {
  if (sdkKindOf(pkg) !== null || isBrowserApp(pkg)) {
    return false;
  }
  const identity = packageIdentity(pkg);
  if (identity === undefined) {
    return false;
  }
  if (BROWSER_SAFE_LIBRARIES.has(identity)) {
    return false;
  }
  // Plugin packages have browser-safe UI entries; traversal checks the actual entry graph.
  if (pkg.role === "plugin" || (identity.startsWith("plugin-") && identity !== "plugin-sdk" && identity !== "plugin-lint")) {
    return false;
  }
  if (SERVER_IDENTITIES.has(identity) || identity.startsWith("storage-mikro-")) {
    return true;
  }
  if (/^(?:server|backend)(?:$|[-_])/.test(identity) || /(?:^|[-_])(?:server|host|kernel|backend)$/.test(identity)) {
    return true;
  }
  const dir = normalizeRepoPath(pkg.dir);
  return dir.startsWith("apps/") || dir.startsWith("tooling/") || dir.startsWith("sdks/");
}

function barePackageName(specifier: string): string | undefined {
  if (
    specifier === ""
    || specifier.startsWith(".")
    || specifier.startsWith("/")
    || specifier.startsWith("\\")
    || /^[A-Za-z]:[\\/]/.test(specifier)
    || specifier.startsWith("node:")
    || specifier.startsWith("bun:")
    || specifier === "bun"
    || specifier.startsWith("bun/")
  ) {
    return undefined;
  }
  if (specifier.startsWith("@")) {
    const first = specifier.indexOf("/");
    if (first < 0) {
      return specifier;
    }
    const second = specifier.indexOf("/", first + 1);
    return second < 0 ? specifier : specifier.slice(0, second);
  }
  const slash = specifier.indexOf("/");
  return slash < 0 ? specifier : specifier.slice(0, slash);
}

function isServerOnlyExternalPackage(name: string): boolean {
  if (SERVER_ONLY_EXTERNAL_PACKAGES.has(name)) {
    return true;
  }
  return SERVER_ONLY_EXTERNAL_PREFIXES.some((prefix) =>
    prefix.endsWith("/") ? name.startsWith(prefix) : name === prefix || name.startsWith(`${prefix}/`));
}

function isServerOnlySpecifier(specifier: string, workspaceNames: ReadonlySet<string>): boolean {
  const name = barePackageName(specifier);
  if (name === undefined) {
    return false;
  }
  if (isServerOnlyExternalPackage(name)) {
    return true;
  }
  const identity = internalIdentityOf(name, workspaceNames);
  if (identity === undefined) {
    return false;
  }
  if (BROWSER_SAFE_LIBRARIES.has(identity) || identity === "client-sdk" || identity === "ui-sdk" || identity === "app") {
    return false;
  }
  if (identity.startsWith("plugin-") && identity !== "plugin-sdk" && identity !== "plugin-lint") {
    return false;
  }
  if (SERVER_IDENTITIES.has(identity) || identity.startsWith("storage-mikro-")) {
    return true;
  }
  return /^(?:server|backend)(?:$|[-_])/.test(identity) || /(?:^|[-_])(?:server|host|kernel|backend)$/.test(identity);
}

function isBuiltinSpecifier(specifier: string): boolean {
  if (specifier.startsWith("node:") || specifier.startsWith("bun:") || specifier === "bun" || specifier.startsWith("bun/")) {
    return true;
  }
  if (NODE_BUILTINS.has(specifier)) {
    return true;
  }
  const slash = specifier.indexOf("/");
  return slash > 0 && NODE_BUILTINS.has(specifier.slice(0, slash));
}

function exportTargetFile(value: unknown): string | undefined {
  if (typeof value === "string") {
    return normalizeRepoPath(value);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = exportTargetFile(item);
      if (target !== undefined) {
        return target;
      }
    }
    return undefined;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Readonly<Record<string, unknown>>;
    for (const condition of ["browser", "import", "default"]) {
      if (condition in record) {
        const target = exportTargetFile(record[condition]);
        if (target !== undefined) {
          return target;
        }
      }
    }
  }
  return undefined;
}

function exportKeyName(key: string): string {
  return key === "." ? "" : key.replace(/^\.\//, "");
}

function browserSdkEntryFiles(pkg: WorkspacePackage, kind: SdkKind): ReadonlySet<string> {
  const files = new Set<string>();
  const exportsField: unknown = pkg.manifest.exports;
  if (typeof exportsField === "string") {
    const target = exportTargetFile(exportsField);
    if (target !== undefined) {
      files.add(target);
    }
    return files;
  }
  if (exportsField === null || typeof exportsField !== "object" || Array.isArray(exportsField)) {
    files.add("src/index.ts");
    return files;
  }
  for (const [key, value] of Object.entries(exportsField as Readonly<Record<string, unknown>>)) {
    if (!key.startsWith(".") || key.includes("*")) {
      continue;
    }
    const name = exportKeyName(key);
    const isBrowserEntry = kind === "ui-sdk"
      ? BROWSER_UI_SDK_EXPORTS.has(name)
      : !NODE_SDK_EXPORTS.has(name);
    if (!isBrowserEntry) {
      continue;
    }
    const target = exportTargetFile(value);
    if (target !== undefined) {
      files.add(target);
    }
  }
  if (files.size === 0 && kind === "client-sdk") {
    files.add("src/index.ts");
  }
  return files;
}

function isBrowserAppSourceFile(file: string): boolean {
  const path = normalizeRepoPath(file);
  if (!path.startsWith("src/")) {
    return false;
  }
  if (/\.d\.[cm]?ts$/i.test(path)) {
    return false;
  }
  if (/(?:^|\/)(?:tests?|__tests__|specs?|e2e|scripts|build)(?:\/|$)/i.test(path)) {
    return false;
  }
  if (/\.(?:test|spec|stories)\.[cm]?[jt]sx?$/i.test(path)) {
    return false;
  }
  if (/^(?:src\/)?(?:setupTests|testSetup|vitest\.setup)\.[cm]?[jt]sx?$/i.test(path)) {
    return false;
  }
  return /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(path);
}

function sourceFileOf(edge: ArchitectureEdge): string {
  const dir = normalizeRepoPath(edge.from.dir).replace(/\/+$/, "");
  const file = normalizeRepoPath(edge.finding.file).replace(/^\/+/, "");
  if (file === dir || file.startsWith(`${dir}/`)) {
    return file;
  }
  return `${dir}/${file}`;
}

function destinationFileOf(edge: ArchitectureEdge): string | undefined {
  if (edge.repoTarget === undefined) {
    return undefined;
  }
  const target = normalizeRepoPath(edge.repoTarget);
  return target === "" ? undefined : target;
}

function isInstalledDependency(file: string): boolean {
  return file.startsWith("node_modules/") || file.includes("/node_modules/");
}

function compareEdges(a: ArchitectureEdge, b: ArchitectureEdge): number {
  const left = a.finding;
  const right = b.finding;
  if (left.line !== right.line) return left.line - right.line;
  if (left.specifier !== right.specifier) return left.specifier < right.specifier ? -1 : 1;
  if (left.form !== right.form) return left.form < right.form ? -1 : 1;
  if (left.typeOnly !== right.typeOnly) return left.typeOnly ? 1 : -1;
  const leftTarget = destinationFileOf(a) ?? "";
  const rightTarget = destinationFileOf(b) ?? "";
  if (leftTarget !== rightTarget) return leftTarget < rightTarget ? -1 : 1;
  return 0;
}

function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.specifier !== b.specifier) return a.specifier < b.specifier ? -1 : 1;
  const leftForm = a.form ?? "";
  const rightForm = b.form ?? "";
  if (leftForm !== rightForm) return leftForm < rightForm ? -1 : 1;
  if (a.owner !== b.owner) return a.owner < b.owner ? -1 : 1;
  if (a.fix !== b.fix) return a.fix < b.fix ? -1 : 1;
  return 0;
}

function diagnosticFor(edge: ArchitectureEdge, owner: string, fix: string): Diagnostic {
  return {
    rule: ARCHITECTURE_RUNTIME_RULE,
    file: sourceFileOf(edge),
    line: edge.finding.line,
    specifier: edge.finding.specifier,
    owner,
    fix,
    form: edge.finding.form,
  };
}

function builtinDiagnostic(edge: ArchitectureEdge, trace: readonly string[]): Diagnostic {
  const specifier = edge.finding.specifier;
  const chain = [...trace, specifier].join(" -> ");
  const fix = `keep browser-facing runtime code free of the Node/Bun builtin "${specifier}": replace it with a browser-safe API or move this work behind a server boundary (trace: ${chain})`;
  return diagnosticFor(edge, specifier, fix);
}

function serverOnlyDiagnostic(edge: ArchitectureEdge, label: string, trace: readonly string[]): Diagnostic {
  const chain = [...trace, label].join(" -> ");
  const fix = `do not import server-only package ${label} from browser-facing code: keep this module browser-safe or reach the server through the client SDK (trace: ${chain})`;
  return diagnosticFor(edge, label, fix);
}

/**
 * The `architecture-runtime-boundary` policy over the resolved architecture
 * edges of a checkout.
 */
export function architectureRuntime(edges: readonly ArchitectureEdge[]): Diagnostic[] {
  const outgoing = new Map<string, ArchitectureEdge[]>();
  const rootFiles = new Set<string>();
  const sdkEntries = new Map<string, ReadonlySet<string>>();
  const workspaceNames = new Set<string>();

  for (const edge of edges) {
    if (edge.from.name !== "") {
      workspaceNames.add(edge.from.name);
    }
    if (edge.target !== null && edge.target.name !== "") {
      workspaceNames.add(edge.target.name);
    }
    const source = sourceFileOf(edge);
    const list = outgoing.get(source);
    if (list === undefined) {
      outgoing.set(source, [edge]);
    } else {
      list.push(edge);
    }

    const kind = sdkKindOf(edge.from);
    if (kind !== null) {
      const cacheKey = `${edge.from.dir}::${kind}`;
      let entries = sdkEntries.get(cacheKey);
      if (entries === undefined) {
        entries = browserSdkEntryFiles(edge.from, kind);
        sdkEntries.set(cacheKey, entries);
      }
      if (entries.has(normalizeRepoPath(edge.finding.file))) {
        rootFiles.add(source);
      }
    } else if (isBrowserApp(edge.from) && isBrowserAppSourceFile(edge.finding.file)) {
      rootFiles.add(source);
    }
  }

  for (const list of outgoing.values()) {
    list.sort(compareEdges);
  }

  const pending: { readonly file: string; readonly trace: readonly string[] }[] = [];
  const visited = new Set<string>();
  for (const root of [...rootFiles].sort()) {
    if (!visited.has(root)) {
      visited.add(root);
      pending.push({ file: root, trace: [root] });
    }
  }

  const diagnostics: Diagnostic[] = [];
  for (let index = 0; index < pending.length; index += 1) {
    const current = pending[index]!;
    const list = outgoing.get(current.file);
    if (list === undefined) {
      continue;
    }
    for (const edge of list) {
      if (edge.finding.typeOnly || edge.finding.specifier === "") {
        continue;
      }

      if (isBuiltinSpecifier(edge.finding.specifier)) {
        diagnostics.push(builtinDiagnostic(edge, current.trace));
      } else if (edge.target !== null) {
        if (isServerOnlyPackage(edge.target)) {
          diagnostics.push(serverOnlyDiagnostic(edge, edge.target.name, current.trace));
        }
      } else if (isServerOnlySpecifier(edge.finding.specifier, workspaceNames)) {
        const label = barePackageName(edge.finding.specifier) ?? edge.finding.specifier;
        diagnostics.push(serverOnlyDiagnostic(edge, label, current.trace));
      }

      const destination = destinationFileOf(edge);
      if (destination === undefined || isInstalledDependency(destination)) {
        continue;
      }
      if (edge.target !== null && isServerOnlyPackage(edge.target)) {
        continue;
      }
      if (visited.has(destination)) {
        continue;
      }
      visited.add(destination);
      pending.push({ file: destination, trace: [...current.trace, destination] });
    }
  }

  return diagnostics.sort(compareDiagnostics);
}
