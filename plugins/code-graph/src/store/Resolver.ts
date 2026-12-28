import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, posix, relative } from "node:path";

import { EdgeKind, EdgeProvenance, SymbolKind } from "../Names";
import type {
  ExtractedFile,
  ExtractedImport,
  ExtractedRef,
  ExtractedSymbol,
  SymbolEdgeRow,
  SymbolNodeRow,
  UnresolvedRefRow,
} from "../Types";

export interface ResolveCheckoutGraphInput {
  readonly checkoutId: string;
  readonly files: ReadonlyMap<string, ExtractedFile>;
  readonly workspacePackages?: ReadonlyMap<string, string>;
}

export interface ResolvedCheckoutGraph {
  readonly nodes: readonly SymbolNodeRow[];
  readonly edges: readonly SymbolEdgeRow[];
  readonly unresolvedRefs: readonly UnresolvedRefRow[];
}

const MODULE_LOCAL_ID = "<module>";
const MAX_BARREL_HOPS = 3;
const LEGACY_WORKSPACE_ROOTS: readonly string[] = ["packages", "apps"];
const DECLARED_WORKSPACE_ROOTS: ReadonlySet<string> = new Set(["apps", "packages", "sdks", "plugins", "tooling"]);

const RESOLUTION_SUFFIXES: readonly string[] = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  "/index.ts",
  "/index.tsx",
  "/index.js",
  "/index.jsx",
  ".py",
  "/__init__.py",
  ".go",
  ".rs",
];

const JS_EXTENSION_RE = /\.(?:mjs|cjs|js|jsx)$/i;

export function makeNodeId(relPath: string, localId: string): string {
  return `${relPath}::${localId}`;
}

export function makeModuleNodeId(relPath: string): string {
  return `${relPath}::${MODULE_LOCAL_ID}`;
}

export function splitNameSegments(name: string): readonly string[] {
  const cleaned = name.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
  if (cleaned === "") {
    return [];
  }
  const spaced = cleaned
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ");
  const out = new Set<string>();
  for (const raw of spaced.split(/\s+/)) {
    const lower = raw.toLowerCase();
    if (lower.length >= 2) {
      out.add(lower);
    }
  }
  return [...out];
}

function realpathOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function isInsideProject(rootReal: string, candidate: string): boolean {
  const candidateReal = realpathOrNull(candidate);
  if (candidateReal === null) {
    return false;
  }
  const rel = relative(rootReal, candidateReal);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel));
}

function readWorkspacePatterns(rootPath: string, rootReal: string): readonly string[] | null {
  const manifestPath = join(rootPath, "package.json");
  if (!isInsideProject(rootReal, manifestPath)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const workspaces = (parsed as { readonly workspaces?: unknown }).workspaces;
  const packages = Array.isArray(workspaces)
    ? workspaces
    : typeof workspaces === "object" && workspaces !== null
      ? (workspaces as { readonly packages?: unknown }).packages
      : undefined;
  if (!Array.isArray(packages)) {
    return null;
  }
  return packages.filter((entry): entry is string => typeof entry === "string");
}

function workspaceRootFromPattern(pattern: string): string | null {
  const normalized = pattern.trim().replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!normalized.endsWith("/*")) {
    return null;
  }
  const segments = normalized.slice(0, -2).split("/");
  if (segments.length !== 1) {
    return null;
  }
  const root = segments[0]!;
  return DECLARED_WORKSPACE_ROOTS.has(root) ? root : null;
}

function projectWorkspaceRoots(rootPath: string, rootReal: string): readonly string[] {
  const patterns = readWorkspacePatterns(rootPath, rootReal);
  if (patterns === null) {
    return LEGACY_WORKSPACE_ROOTS;
  }
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const pattern of patterns) {
    const root = workspaceRootFromPattern(pattern);
    if (root !== null && !seen.has(root)) {
      seen.add(root);
      roots.push(root);
    }
  }
  return roots.length > 0 ? roots : LEGACY_WORKSPACE_ROOTS;
}

function projectRelative(value: string): string | null {
  if (/^[A-Za-z]:/.test(value)) {
    return null;
  }
  const normalized = posix.normalize(value.replaceAll("\\", "/"));
  if (normalized === "" || normalized === "." || normalized === ".." || normalized.startsWith("../") || posix.isAbsolute(normalized)) {
    return null;
  }
  return normalized;
}

export function discoverWorkspacePackages(rootPath: string): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  const rootReal = realpathOrNull(rootPath);
  if (rootReal === null) {
    return result;
  }
  const scanned = new Set<string>();
  for (const bucket of projectWorkspaceRoots(rootPath, rootReal)) {
    const bucketDir = join(rootPath, bucket);
    if (scanned.has(bucket) || !existsSync(bucketDir) || !isInsideProject(rootReal, bucketDir)) {
      continue;
    }
    scanned.add(bucket);
    let entries;
    try {
      entries = readdirSync(bucketDir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const pkgDir = join(bucketDir, entry.name);
      const pkgJsonPath = join(pkgDir, "package.json");
      if (!isInsideProject(rootReal, pkgDir) || !isInsideProject(rootReal, pkgJsonPath) || !existsSync(pkgJsonPath)) {
        continue;
      }
      try {
        const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
          readonly name?: unknown;
          readonly exports?: unknown;
          readonly main?: unknown;
        };
        if (typeof parsed.name !== "string" || parsed.name.trim() === "") {
          continue;
        }
        const pkgRelDir = posix.normalize(`${bucket}/${entry.name}`);
        const pkgName = parsed.name.trim();
        const rootEntry = pickPackageEntry(rootPath, rootReal, pkgRelDir, parsed);
        if (rootEntry !== null) {
          result.set(pkgName, rootEntry);
        }
        if (typeof parsed.exports === "object" && parsed.exports !== null) {
          for (const [expKey, expVal] of Object.entries(parsed.exports as Record<string, unknown>)) {
            if (expKey === "." || expKey.includes("*")) {
              continue;
            }
            const target = extractExportTarget(expVal);
            if (target !== null) {
              const subName = `${pkgName}/${expKey.replace(/^\.\//, "")}`;
              const subRel = projectRelative(`${pkgRelDir}/${target.replace(/^\.\//, "")}`);
              if (subRel !== null) {
                result.set(subName, subRel);
              }
            }
          }
        }
      } catch {
        // ignore malformed package.json
      }
    }
  }
  return result;
}

function extractExportTarget(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, unknown>;
    for (const key of ["repo", "import", "default"]) {
      if (typeof obj[key] === "string") {
        return obj[key] as string;
      }
    }
  }
  return null;
}

function pickPackageEntry(
  rootPath: string,
  rootReal: string,
  pkgRelDir: string,
  parsed: { readonly exports?: unknown; readonly main?: unknown },
): string | null {
  const candidates: string[] = [];
  if (typeof parsed.exports === "string") {
    candidates.push(parsed.exports);
  } else if (typeof parsed.exports === "object" && parsed.exports !== null) {
    const dot = extractExportTarget((parsed.exports as Record<string, unknown>)["."]);
    if (dot !== null) {
      candidates.push(dot);
    }
  }
  if (typeof parsed.main === "string") {
    candidates.push(parsed.main);
  }
  candidates.push("./src/index.ts", "./src/index.tsx", "./index.ts", "./src/index.js", "./index.js");

  for (const cand of candidates) {
    const norm = projectRelative(`${pkgRelDir}/${cand.replace(/^\.\//, "")}`);
    if (norm !== null && isInsideProject(rootReal, join(rootPath, norm))) {
      return norm;
    }
  }
  return posix.normalize(`${pkgRelDir}/src/index.ts`);
}

function tryMatchKnownFile(baseCandidate: string, knownFiles: ReadonlySet<string>): string | null {
  const bases = [baseCandidate];
  if (JS_EXTENSION_RE.test(baseCandidate)) {
    bases.push(baseCandidate.replace(JS_EXTENSION_RE, ""));
  }
  for (const base of bases) {
    for (const suffix of RESOLUTION_SUFFIXES) {
      const candidate = suffix === "" ? base : `${base}${suffix}`;
      if (knownFiles.has(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function resolveImportSpecifier(
  fromRelPath: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
  workspacePackages?: ReadonlyMap<string, string>,
): string | null {
  const trimmed = specifier.trim();
  if (trimmed === "") {
    return null;
  }

  if (trimmed.startsWith(".")) {
    const dir = posix.dirname(fromRelPath);
    const joined = posix.normalize(dir === "." ? trimmed : `${dir}/${trimmed}`);
    return tryMatchKnownFile(joined, knownFiles);
  }

  if (workspacePackages !== undefined && workspacePackages.size > 0) {
    const exactEntry = workspacePackages.get(trimmed);
    if (exactEntry !== undefined) {
      const matched = tryMatchKnownFile(exactEntry, knownFiles);
      if (matched !== null) {
        return matched;
      }
    }

    let bestPkg: string | null = null;
    let bestEntry: string | null = null;
    for (const [pkgName, entryRel] of workspacePackages.entries()) {
      if (trimmed.startsWith(`${pkgName}/`)) {
        if (bestPkg === null || pkgName.length > bestPkg.length) {
          bestPkg = pkgName;
          bestEntry = entryRel;
        }
      }
    }
    if (bestPkg !== null && bestEntry !== null) {
      const subPath = trimmed.slice(bestPkg.length + 1);
      const entryDir = posix.dirname(bestEntry);
      const pkgRoot = entryDir.endsWith("/src") ? entryDir.slice(0, -4) : entryDir;
      for (const prefix of [entryDir, `${pkgRoot}/src`, pkgRoot]) {
        const candidate = posix.normalize(`${prefix}/${subPath}`);
        const matched = tryMatchKnownFile(candidate, knownFiles);
        if (matched !== null) {
          return matched;
        }
      }
    }
  }

  // Python dotted module path fallback (e.g. "pkg.sub.mod" -> "pkg/sub/mod.py")
  if (!trimmed.includes("/") && trimmed.includes(".")) {
    const slashed = trimmed.replaceAll(".", "/");
    const matched = tryMatchKnownFile(slashed, knownFiles);
    if (matched !== null) {
      return matched;
    }
  }

  return tryMatchKnownFile(trimmed, knownFiles);
}

interface FileSymbolIndex {
  readonly moduleNodeId: string | null;
  readonly byLocalId: ReadonlyMap<string, SymbolNodeRow>;
  readonly symbolByLocalId: ReadonlyMap<string, ExtractedSymbol>;
  readonly byName: ReadonlyMap<string, readonly SymbolNodeRow[]>;
  readonly exportedByName: ReadonlyMap<string, readonly SymbolNodeRow[]>;
  readonly classMembers: ReadonlyMap<string, ReadonlyMap<string, SymbolNodeRow>>;
}

interface ResolvedBinding {
  readonly targetNodeIds: readonly string[];
  readonly namespaceFile: string | null;
}

export function resolveCheckoutGraph(input: ResolveCheckoutGraphInput): ResolvedCheckoutGraph {
  const { checkoutId, files, workspacePackages } = input;
  const sortedRelPaths = [...files.keys()].sort();
  const knownFiles = new Set<string>(sortedRelPaths);

  const nodes: SymbolNodeRow[] = [];
  const fileIndices = new Map<string, FileSymbolIndex>();
  const repoExportedByName = new Map<string, SymbolNodeRow[]>();

  // Step 1: Materialize SymbolNodeRows for all files deterministically.
  for (const relPath of sortedRelPaths) {
    const extracted = files.get(relPath)!;
    const needsModuleNode =
      extracted.imports.length > 0 ||
      extracted.refs.some((ref) => ref.fromLocalId === null) ||
      extracted.symbols.length === 0;

    let moduleNodeId: string | null = null;
    const byLocalId = new Map<string, SymbolNodeRow>();
    const symbolByLocalId = new Map<string, ExtractedSymbol>();
    const byName = new Map<string, SymbolNodeRow[]>();
    const exportedByName = new Map<string, SymbolNodeRow[]>();
    const classMembers = new Map<string, Map<string, SymbolNodeRow>>();

    if (needsModuleNode) {
      moduleNodeId = makeModuleNodeId(relPath);
      const baseName = posix.basename(relPath);
      const moduleNode: SymbolNodeRow = {
        checkoutId,
        nodeId: moduleNodeId,
        kind: SymbolKind.Module,
        name: baseName,
        nameLower: baseName.toLowerCase(),
        qualifiedName: relPath,
        relPath,
        language: extracted.language,
        startLine: 1,
        endLine: Math.max(1, extracted.lineCount),
        signature: `module ${relPath}`,
        docstring: null,
        returnType: null,
        isExported: true,
      };
      nodes.push(moduleNode);
      byLocalId.set(MODULE_LOCAL_ID, moduleNode);
    }

    for (const sym of extracted.symbols) {
      const nodeId = makeNodeId(relPath, sym.localId);
      const row: SymbolNodeRow = {
        checkoutId,
        nodeId,
        kind: sym.kind,
        name: sym.name,
        nameLower: sym.name.toLowerCase(),
        qualifiedName: sym.qualifiedName,
        relPath,
        language: extracted.language,
        startLine: sym.startLine,
        endLine: sym.endLine,
        signature: sym.signature,
        docstring: sym.docstring,
        returnType: sym.returnType,
        isExported: sym.isExported,
      };
      nodes.push(row);
      byLocalId.set(sym.localId, row);
      symbolByLocalId.set(sym.localId, sym);

      const list = byName.get(sym.name) ?? [];
      list.push(row);
      byName.set(sym.name, list);

      if (sym.isExported) {
        const expList = exportedByName.get(sym.name) ?? [];
        expList.push(row);
        exportedByName.set(sym.name, expList);

        const repoList = repoExportedByName.get(sym.name) ?? [];
        repoList.push(row);
        repoExportedByName.set(sym.name, repoList);
      }

      if (sym.parentLocalId !== null) {
        let members = classMembers.get(sym.parentLocalId);
        if (members === undefined) {
          members = new Map<string, SymbolNodeRow>();
          classMembers.set(sym.parentLocalId, members);
        }
        if (!members.has(sym.name)) {
          members.set(sym.name, row);
        }
      }
    }

    fileIndices.set(relPath, {
      moduleNodeId,
      byLocalId,
      symbolByLocalId,
      byName,
      exportedByName,
      classMembers,
    });
  }

  // Pre-resolve import specifiers per file so barrel traversal is fast & deterministic.
  const resolvedImportTargets = new Map<string, ReadonlyArray<{ readonly imp: ExtractedImport; readonly targetFile: string | null }>>();
  for (const relPath of sortedRelPaths) {
    const extracted = files.get(relPath)!;
    const entries = extracted.imports.map((imp) => ({
      imp,
      targetFile: resolveImportSpecifier(relPath, imp.specifier, knownFiles, workspacePackages),
    }));
    resolvedImportTargets.set(relPath, entries);
  }

  // Resolve an exported symbol in `targetFile`, following 1..MAX_BARREL_HOPS re-export hops with cycle protection.
  function resolveExportedSymbolInFile(
    targetFile: string,
    exportedName: string,
    hopsRemaining: number,
    visited: Set<string>,
  ): readonly SymbolNodeRow[] {
    const visitKey = `${targetFile}::${exportedName}`;
    if (visited.has(visitKey)) {
      return [];
    }
    visited.add(visitKey);

    const idx = fileIndices.get(targetFile);
    if (idx === undefined) {
      return [];
    }

    if (exportedName === "*") {
      const targetModule = idx.moduleNodeId !== null ? idx.byLocalId.get(MODULE_LOCAL_ID) : undefined;
      return targetModule !== undefined ? [targetModule] : [];
    }

    // Direct export match in targetFile
    const direct = idx.exportedByName.get(exportedName);
    if (direct !== undefined && direct.length > 0) {
      return direct;
    }

    // Default export fallback: if exportedName === "default", match single exported symbol or symbol named "default"
    if (exportedName === "default") {
      const def = idx.byName.get("default");
      if (def !== undefined && def.length > 0) {
        return def;
      }
      const allExported = [...idx.exportedByName.values()].flat();
      if (allExported.length === 1) {
        return allExported;
      }
    }

    if (hopsRemaining <= 0) {
      return [];
    }

    // Follow re-exports (`isReExport === true`) in targetFile
    const targetImports = resolvedImportTargets.get(targetFile) ?? [];
    const found: SymbolNodeRow[] = [];
    const seenNodeIds = new Set<string>();

    for (const { imp, targetFile: nextFile } of targetImports) {
      if (!imp.isReExport || nextFile === null) {
        continue;
      }
      let nextName: string | null = null;
      if (imp.importedName === "*" && (imp.localAlias === "*" || imp.localAlias === "")) {
        // `export * from "./sub"` forwards `exportedName`
        nextName = exportedName;
      } else if (imp.localAlias === exportedName) {
        // `export { foo as bar } from "./sub"` or `export { foo } from "./sub"`
        nextName = imp.importedName;
      } else if (imp.importedName === "*" && imp.localAlias === exportedName) {
        // `export * as ns from "./sub"`
        nextName = "*";
      }

      if (nextName !== null) {
        const hopped = resolveExportedSymbolInFile(nextFile, nextName, hopsRemaining - 1, visited);
        for (const node of hopped) {
          if (!seenNodeIds.has(node.nodeId)) {
            seenNodeIds.add(node.nodeId);
            found.push(node);
          }
        }
      }
    }

    return found;
  }

  // Track deduplicated edges by composite primary key: `${sourceId}\0${targetId}\0${kind}\0${callLine}`
  const edgeMap = new Map<string, SymbolEdgeRow>();
  function recordEdge(edge: SymbolEdgeRow): void {
    if (edge.sourceId === edge.targetId && (edge.kind === EdgeKind.Imports || edge.kind === EdgeKind.ReExports)) {
      return;
    }
    const key = `${edge.sourceId}\0${edge.targetId}\0${edge.kind}\0${edge.callLine}`;
    const existing = edgeMap.get(key);
    if (existing === undefined || edge.confidence > existing.confidence) {
      edgeMap.set(key, edge);
    }
  }

  // Track deduplicated unresolved refs by PK: `${fromNodeId}\0${refName}\0${callLine}`
  const unresolvedMap = new Map<string, UnresolvedRefRow>();
  function recordUnresolved(row: UnresolvedRefRow): void {
    const key = `${row.fromNodeId}\0${row.refName}\0${row.callLine}`;
    if (!unresolvedMap.has(key)) {
      unresolvedMap.set(key, row);
    }
  }

  // Step 2: Emit parent -> child Contains edges and resolve imports/re-exports per file.
  const fileBindings = new Map<string, ReadonlyMap<string, ResolvedBinding>>();

  for (const relPath of sortedRelPaths) {
    const extracted = files.get(relPath)!;
    const idx = fileIndices.get(relPath)!;

    for (const sym of extracted.symbols) {
      if (sym.parentLocalId !== null) {
        const parentNode = idx.byLocalId.get(sym.parentLocalId);
        const childNode = idx.byLocalId.get(sym.localId);
        if (parentNode !== undefined && childNode !== undefined) {
          recordEdge({
            checkoutId,
            sourceId: parentNode.nodeId,
            targetId: childNode.nodeId,
            kind: EdgeKind.Contains,
            provenance: EdgeProvenance.Ast,
            confidence: 0.98,
            callLine: sym.startLine,
          });
        }
      }
    }

    const bindings = new Map<string, ResolvedBinding>();
    const importEntries = resolvedImportTargets.get(relPath) ?? [];
    const sourceModuleId = idx.moduleNodeId ?? makeModuleNodeId(relPath);

    for (const { imp, targetFile } of importEntries) {
      if (targetFile === null) {
        continue;
      }
      const targetIdx = fileIndices.get(targetFile);
      if (targetIdx === undefined) {
        continue;
      }
      const edgeKind = imp.isReExport ? EdgeKind.ReExports : EdgeKind.Imports;
      const fallbackTargetModuleId =
        targetIdx.moduleNodeId ??
        (targetIdx.byLocalId.values().next().value as SymbolNodeRow | undefined)?.nodeId ??
        null;

      if (imp.importedName === "*") {
        if (imp.isReExport && (imp.localAlias === "*" || imp.localAlias === "")) {
          // `export * from "./target"` — link to target module and also follow chained barrels up to MAX_BARREL_HOPS
          const barrelModuleTargets = collectWildcardBarrelTargets(targetFile, MAX_BARREL_HOPS, new Set([relPath]));
          for (const modTargetFile of barrelModuleTargets) {
            const modIdx = fileIndices.get(modTargetFile);
            const modId =
              modIdx?.moduleNodeId ??
              (modIdx?.byLocalId.values().next().value as SymbolNodeRow | undefined)?.nodeId ??
              null;
            if (modId !== null) {
              recordEdge({
                checkoutId,
                sourceId: sourceModuleId,
                targetId: modId,
                kind: edgeKind,
                provenance: EdgeProvenance.Ast,
                confidence: 0.95,
                callLine: imp.line,
              });
            }
          }
        } else {
          if (fallbackTargetModuleId !== null) {
            recordEdge({
              checkoutId,
              sourceId: sourceModuleId,
              targetId: fallbackTargetModuleId,
              kind: edgeKind,
              provenance: EdgeProvenance.Ast,
              confidence: 0.95,
              callLine: imp.line,
            });
          }
          if (imp.localAlias !== "" && imp.localAlias !== "*") {
            bindings.set(imp.localAlias, {
              targetNodeIds: fallbackTargetModuleId !== null ? [fallbackTargetModuleId] : [],
              namespaceFile: targetFile,
            });
          }
        }
        continue;
      }

      const resolvedSymbols = resolveExportedSymbolInFile(
        targetFile,
        imp.importedName,
        MAX_BARREL_HOPS,
        new Set<string>(),
      );

      if (resolvedSymbols.length > 0) {
        for (const targetSym of resolvedSymbols) {
          recordEdge({
            checkoutId,
            sourceId: sourceModuleId,
            targetId: targetSym.nodeId,
            kind: edgeKind,
            provenance: EdgeProvenance.Ast,
            confidence: 0.95,
            callLine: imp.line,
          });
        }
        if (!imp.isReExport && imp.localAlias !== "") {
          bindings.set(imp.localAlias, {
            targetNodeIds: resolvedSymbols.map((s) => s.nodeId),
            namespaceFile: null,
          });
        }
      } else if (fallbackTargetModuleId !== null) {
        recordEdge({
          checkoutId,
          sourceId: sourceModuleId,
          targetId: fallbackTargetModuleId,
          kind: edgeKind,
          provenance: EdgeProvenance.Ast,
          confidence: 0.95,
          callLine: imp.line,
        });
      }
    }

    fileBindings.set(relPath, bindings);
  }

  function collectWildcardBarrelTargets(
    startFile: string,
    hopsRemaining: number,
    visitedFiles: Set<string>,
  ): readonly string[] {
    if (visitedFiles.has(startFile)) {
      return [];
    }
    visitedFiles.add(startFile);
    const out = [startFile];
    if (hopsRemaining <= 0) {
      return out;
    }
    const entries = resolvedImportTargets.get(startFile) ?? [];
    for (const { imp, targetFile } of entries) {
      if (imp.isReExport && imp.importedName === "*" && targetFile !== null) {
        out.push(...collectWildcardBarrelTargets(targetFile, hopsRemaining - 1, visitedFiles));
      }
    }
    return out;
  }

  // Build base-class map (`classNodeId -> baseClassNodeIds`) from Extends / Implements refs first,
  // or resolve base classes dynamically during Tier 1 `this`/`super` resolution.
  const baseClassesByClassKey = new Map<string, readonly { readonly relPath: string; readonly classLocalId: string }[]>();
  for (const relPath of sortedRelPaths) {
    const extracted = files.get(relPath)!;
    const idx = fileIndices.get(relPath)!;
    const bindings = fileBindings.get(relPath)!;
    for (const ref of extracted.refs) {
      if (ref.kind !== EdgeKind.Extends && ref.kind !== EdgeKind.Implements) {
        continue;
      }
      if (ref.fromLocalId === null) {
        continue;
      }
      const fromSym = idx.symbolByLocalId.get(ref.fromLocalId);
      if (fromSym === undefined) {
        continue;
      }
      const baseTail = extractNameTail(ref.refName);
      const targets = resolveCandidateNodesForBase(relPath, baseTail, idx, bindings, repoExportedByName);
      if (targets.length === 1) {
        const target = targets[0]!;
        const targetFileIdx = fileIndices.get(target.relPath);
        if (targetFileIdx !== undefined) {
          for (const [candLocalId, candRow] of targetFileIdx.byLocalId.entries()) {
            if (candRow.nodeId === target.nodeId) {
              const classKey = `${relPath}::${fromSym.localId}`;
              const prev = baseClassesByClassKey.get(classKey) ?? [];
              baseClassesByClassKey.set(classKey, [...prev, { relPath: target.relPath, classLocalId: candLocalId }]);
              break;
            }
          }
        }
      }
    }
  }

  // Step 3: Tiered reference resolution across all files.
  for (const relPath of sortedRelPaths) {
    const extracted = files.get(relPath)!;
    const idx = fileIndices.get(relPath)!;
    const bindings = fileBindings.get(relPath)!;

    for (const ref of extracted.refs) {
      const fromNode =
        ref.fromLocalId !== null
          ? idx.byLocalId.get(ref.fromLocalId) ?? (idx.moduleNodeId !== null ? idx.byLocalId.get(MODULE_LOCAL_ID) : undefined)
          : idx.moduleNodeId !== null
            ? idx.byLocalId.get(MODULE_LOCAL_ID)
            : undefined;
      if (fromNode === undefined) {
        continue;
      }

      const resolution = resolveSingleRef(
        relPath,
        ref,
        idx,
        bindings,
        fileIndices,
        baseClassesByClassKey,
        repoExportedByName,
        resolveExportedSymbolInFile,
      );

      if (resolution !== null) {
        for (const targetId of resolution.targetNodeIds) {
          recordEdge({
            checkoutId,
            sourceId: fromNode.nodeId,
            targetId,
            kind: ref.kind,
            provenance: resolution.provenance,
            confidence: resolution.confidence,
            callLine: ref.line,
          });
        }
      } else {
        recordUnresolved({
          checkoutId,
          fromNodeId: fromNode.nodeId,
          refName: ref.refName,
          refKind: ref.kind,
          receiverHint: ref.receiverHint,
          nameTail: extractNameTail(ref.refName),
          relPath,
          callLine: ref.line,
        });
      }
    }
  }

  const sortedEdges = [...edgeMap.values()].sort((a, b) =>
    a.sourceId.localeCompare(b.sourceId) ||
    a.targetId.localeCompare(b.targetId) ||
    a.kind.localeCompare(b.kind) ||
    a.callLine - b.callLine,
  );

  const sortedUnresolved = [...unresolvedMap.values()].sort((a, b) =>
    a.fromNodeId.localeCompare(b.fromNodeId) ||
    a.refName.localeCompare(b.refName) ||
    a.callLine - b.callLine,
  );

  return {
    nodes,
    edges: sortedEdges,
    unresolvedRefs: sortedUnresolved,
  };
}

function extractNameTail(refName: string): string {
  const parts = refName.split(/(?:\.|::|\?\.|->)/).filter((p) => p !== "");
  return parts.length > 0 ? parts[parts.length - 1]! : refName;
}

function resolveCandidateNodesForBase(
  _relPath: string,
  baseName: string,
  idx: FileSymbolIndex,
  bindings: ReadonlyMap<string, ResolvedBinding>,
  repoExportedByName: ReadonlyMap<string, readonly SymbolNodeRow[]>,
): readonly SymbolNodeRow[] {
  const local = idx.byName.get(baseName);
  if (local !== undefined && local.length === 1) {
    return local;
  }
  const bound = bindings.get(baseName);
  if (bound !== undefined && bound.targetNodeIds.length === 1) {
    const repoMatches = repoExportedByName.get(baseName) ?? [];
    const found = repoMatches.find((r) => r.nodeId === bound.targetNodeIds[0]);
    if (found !== undefined) {
      return [found];
    }
  }
  const globalMatches = repoExportedByName.get(baseName);
  if (globalMatches !== undefined && globalMatches.length === 1) {
    return globalMatches;
  }
  return [];
}

const SELF_RECEIVERS: ReadonlySet<string> = new Set(["this", "self", "cls", "super"]);

function findEnclosingClassLocalId(fromLocalId: string | null, idx: FileSymbolIndex): string | null {
  if (fromLocalId === null) {
    return null;
  }
  let current = idx.symbolByLocalId.get(fromLocalId);
  const seen = new Set<string>();
  while (current !== undefined && !seen.has(current.localId)) {
    seen.add(current.localId);
    if (current.kind === SymbolKind.Class || current.kind === SymbolKind.Interface) {
      return current.localId;
    }
    current = current.parentLocalId !== null ? idx.symbolByLocalId.get(current.parentLocalId) : undefined;
  }
  return null;
}

function findMethodOnClassOrBases(
  relPath: string,
  classLocalId: string,
  memberName: string,
  includeSelf: boolean,
  fileIndices: ReadonlyMap<string, FileSymbolIndex>,
  baseClassesByClassKey: ReadonlyMap<string, readonly { readonly relPath: string; readonly classLocalId: string }[]>,
  visited: Set<string>,
): SymbolNodeRow | null {
  const key = `${relPath}::${classLocalId}`;
  if (visited.has(key)) {
    return null;
  }
  visited.add(key);

  if (includeSelf) {
    const idx = fileIndices.get(relPath);
    const member = idx?.classMembers.get(classLocalId)?.get(memberName);
    if (member !== undefined) {
      return member;
    }
  }

  const bases = baseClassesByClassKey.get(key) ?? [];
  for (const base of bases) {
    const found = findMethodOnClassOrBases(
      base.relPath,
      base.classLocalId,
      memberName,
      true,
      fileIndices,
      baseClassesByClassKey,
      visited,
    );
    if (found !== null) {
      return found;
    }
  }
  return null;
}

function resolveSingleRef(
  relPath: string,
  ref: ExtractedRef,
  idx: FileSymbolIndex,
  bindings: ReadonlyMap<string, ResolvedBinding>,
  fileIndices: ReadonlyMap<string, FileSymbolIndex>,
  baseClassesByClassKey: ReadonlyMap<string, readonly { readonly relPath: string; readonly classLocalId: string }[]>,
  repoExportedByName: ReadonlyMap<string, readonly SymbolNodeRow[]>,
  resolveExportedSymbolInFile: (
    targetFile: string,
    exportedName: string,
    hopsRemaining: number,
    visited: Set<string>,
  ) => readonly SymbolNodeRow[],
): { readonly targetNodeIds: readonly string[]; readonly provenance: EdgeProvenance; readonly confidence: number } | null {
  const nameTail = extractNameTail(ref.refName);
  const receiver =
    ref.receiverHint ??
    (ref.refName.includes(".") ? ref.refName.slice(0, ref.refName.lastIndexOf(".")) : null);

  // Tier 1: `this` / `self` / `cls` / `super` inside a class method -> same-class or base-class method (Ast, 0.95)
  if (receiver !== null && SELF_RECEIVERS.has(receiver)) {
    const classLocalId = findEnclosingClassLocalId(ref.fromLocalId, idx);
    if (classLocalId !== null) {
      const target = findMethodOnClassOrBases(
        relPath,
        classLocalId,
        nameTail,
        receiver !== "super",
        fileIndices,
        baseClassesByClassKey,
        new Set<string>(),
      );
      if (target !== null) {
        return {
          targetNodeIds: [target.nodeId],
          provenance: EdgeProvenance.Ast,
          confidence: 0.95,
        };
      }
    }
    return null;
  }

  // Namespace import member access: `ns.foo()` where `ns` is `import * as ns from "./mod"` (Tier 3: Ast, 0.90)
  if (receiver !== null) {
    const nsBinding = bindings.get(receiver);
    if (nsBinding !== undefined && nsBinding.namespaceFile !== null) {
      const exported = resolveExportedSymbolInFile(
        nsBinding.namespaceFile,
        nameTail,
        MAX_BARREL_HOPS,
        new Set<string>(),
      );
      if (exported.length === 1) {
        return {
          targetNodeIds: [exported[0]!.nodeId],
          provenance: EdgeProvenance.Ast,
          confidence: 0.90,
        };
      }
      if (exported.length > 1) {
        return null;
      }
    }

    // Same-file class/enum static access `MyClass.staticMethod()` (Tier 2: Ast, 0.93)
    const localContainers = idx.byName.get(receiver);
    if (localContainers !== undefined && localContainers.length === 1) {
      const containerNode = localContainers[0]!;
      for (const [localId, row] of idx.byLocalId.entries()) {
        if (row.nodeId === containerNode.nodeId) {
          const member = idx.classMembers.get(localId)?.get(nameTail);
          if (member !== undefined) {
            return {
              targetNodeIds: [member.nodeId],
              provenance: EdgeProvenance.Ast,
              confidence: 0.93,
            };
          }
          break;
        }
      }
    }

    // Imported class/enum static access `ImportedClass.staticMethod()` (Tier 3: Ast, 0.90)
    if (nsBinding !== undefined && nsBinding.targetNodeIds.length === 1) {
      const targetNodeId = nsBinding.targetNodeIds[0]!;
      const sepIdx = targetNodeId.indexOf("::");
      if (sepIdx > 0) {
        const targetFile = targetNodeId.slice(0, sepIdx);
        const targetLocalId = targetNodeId.slice(sepIdx + 2);
        const member = fileIndices.get(targetFile)?.classMembers.get(targetLocalId)?.get(nameTail);
        if (member !== undefined) {
          return {
            targetNodeIds: [member.nodeId],
            provenance: EdgeProvenance.Ast,
            confidence: 0.90,
          };
        }
      }
    }

    // Receiver hint present (e.g. `someVar.doWork()`): check unique repo-wide exported method/function match?
    // Only match if unambiguous single exported symbol across repo, otherwise fail closed into unresolved_refs!
    const candidates = repoExportedByName.get(nameTail) ?? [];
    if (candidates.length === 1) {
      return {
        targetNodeIds: [candidates[0]!.nodeId],
        provenance: EdgeProvenance.Heuristic,
        confidence: 0.55,
      };
    }
    return null;
  }

  // Bare identifier reference (`receiver === null`):
  // Tier 2: Same-file lexical symbol match (Ast, 0.93)
  const sameFileMatches = idx.byName.get(nameTail);
  if (sameFileMatches !== undefined && sameFileMatches.length > 0) {
    // Prefer top-level / non-method match if unambiguous, or single match
    if (sameFileMatches.length === 1) {
      return {
        targetNodeIds: [sameFileMatches[0]!.nodeId],
        provenance: EdgeProvenance.Ast,
        confidence: 0.93,
      };
    }
    const topLevel = sameFileMatches.filter((m) => {
      for (const [localId, row] of idx.byLocalId.entries()) {
        if (row.nodeId === m.nodeId) {
          return idx.symbolByLocalId.get(localId)?.parentLocalId === null;
        }
      }
      return false;
    });
    if (topLevel.length === 1) {
      return {
        targetNodeIds: [topLevel[0]!.nodeId],
        provenance: EdgeProvenance.Ast,
        confidence: 0.93,
      };
    }
    // Ambiguous same-file symbols -> fail closed
    return null;
  }

  // Tier 3: Explicit imported binding (`localAlias` -> target file's exported symbol or barrel target) (Ast, 0.90)
  const imported = bindings.get(nameTail);
  if (imported !== undefined && imported.targetNodeIds.length > 0) {
    if (imported.targetNodeIds.length === 1) {
      return {
        targetNodeIds: imported.targetNodeIds,
        provenance: EdgeProvenance.Ast,
        confidence: 0.90,
      };
    }
    return null;
  }

  // Tier 4: Unique repo-wide exported symbol match (Heuristic, 0.55)
  // Tier 5: Ambiguous (2+ candidates) or 0 candidates -> fail closed into unresolved_refs
  const repoCandidates = repoExportedByName.get(nameTail) ?? [];
  if (repoCandidates.length === 1) {
    return {
      targetNodeIds: [repoCandidates[0]!.nodeId],
      provenance: EdgeProvenance.Heuristic,
      confidence: 0.55,
    };
  }

  return null;
}
