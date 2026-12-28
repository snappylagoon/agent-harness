import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, parse as parsePath, resolve } from "node:path";

import { allocateExploreBudget, tierExploreBudget } from "./Budget";
import { scanDynamicBoundaries } from "./DynamicBoundaries";
import { classifyCallerCertainty } from "./Epistemic";
import { EXTRACTOR_VERSION, extractFile } from "./extractors/Registry";
import {
  formatExploreOutput,
  formatGuidanceOutput,
  formatImpactOutput,
  formatOutlineOutput,
  formatStatusOutput,
  type ExploreFileRenderInput,
  type OutlineFileItem,
} from "./Formatter";
import { classifyFileFreshness } from "./Freshness";
import { computeBlastRadius, runRgResidualCheck, traceCallSpine } from "./graph/FlowAndImpact";
import { rankSubgraphWithRwr } from "./graph/Rwr";
import { canServeGraph, currentSnapshot, newRepoIndex, reduceRepoIndex } from "./IndexState";
import { CodeGraphOp, DiffScope, FileFreshnessKind, RepoIndexEventKind, SymbolKind } from "./Names";
import { gitCheckoutIdentity, SqliteGraphStore } from "./store/SqliteGraphStore";
import { HARNESS_SYNTHESIZERS } from "./synthesizers/HarnessSynthesizers";
import type { DynamicBoundary, IndexSnapshot, RepoIndexEvent, RepoIndexState, RgResidualHit, SymbolNodeRow } from "./Types";

export interface RepoTarget {
  readonly name: string;
  readonly rootPath: string;
}

export type ResolvedTargetResult =
  | { readonly ok: true; readonly target: RepoTarget }
  | { readonly ok: false; readonly guidance: string };

function normalizeRootKey(rawPath: string): string {
  let abs = resolve(rawPath);
  try {
    abs = realpathSync(abs);
  } catch {
    // keep resolved path
  }
  const slash = abs.replaceAll("\\", "/").replace(/\/+$/, "");
  return process.platform === "win32" ? slash.toLowerCase() : slash;
}

function isFilesystemRoot(absPath: string): boolean {
  const parsed = parsePath(absPath);
  const cleaned = absPath.replace(/[\\/]+$/, "");
  const rootCleaned = parsed.root.replace(/[\\/]+$/, "");
  return cleaned.toLowerCase() === rootCleaned.toLowerCase();
}

function readDiskTextOrNull(absPath: string): string | null {
  try {
    if (!existsSync(absPath) || !statSync(absPath).isFile()) return null;
    return readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

const GIT_DIFF_TIMEOUT_MS = 5000;

/** Runs git without blocking the event loop. Resolves null on spawn error, timeout (child killed) or non-zero exit. */
function runGitStdout(args: readonly string[], cwd: string): Promise<string | null> {
  return new Promise<string | null>((done) => {
    let settled = false;
    let out = "";
    let child: ReturnType<typeof spawn>;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // already gone
      }
      finish(null);
    }, GIT_DIFF_TIMEOUT_MS);
    try {
      child = spawn("git", [...args], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      finish(null);
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      out += chunk;
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code === 0 ? out : null));
  });
}

async function parseGitDiffHunks(rootPath: string, scope: DiffScope): Promise<ReadonlyMap<string, ReadonlyArray<readonly [number, number]>>> {
  const args =
    scope === DiffScope.Staged
      ? ["diff", "--cached", "--unified=0", "--no-color"]
      : scope === DiffScope.Head
        ? ["diff", "HEAD~1..HEAD", "--unified=0", "--no-color"]
        : ["diff", "--unified=0", "--no-color"];

  const stdout = await runGitStdout(args, rootPath);
  if (stdout === null) return new Map();

  const byFile = new Map<string, Array<readonly [number, number]>>();
  let currentFile: string | null = null;

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim().replaceAll("\\", "/");
      continue;
    }
    if (line.startsWith("+++ /dev/null")) {
      currentFile = null;
      continue;
    }
    if (!currentFile || !line.startsWith("@@")) continue;
    const m = /\+(\d+)(?:,(\d+))?/.exec(line);
    if (!m) continue;
    const start = Number(m[1]);
    const count = m[2] !== undefined ? Number(m[2]) : 1;
    const end = count > 0 ? start + count - 1 : start;
    let ranges = byFile.get(currentFile);
    if (!ranges) {
      ranges = [];
      byFile.set(currentFile, ranges);
    }
    ranges.push([start, Math.max(start, end)]);
  }
  return byFile;
}

export interface EnsureIndexedResult {
  readonly store: SqliteGraphStore;
  readonly checkoutId: string;
  readonly state: RepoIndexState;
  readonly snapshot: IndexSnapshot;
}

export class CodeGraphService {
  readonly dataDir: string;
  private readonly stores = new Map<string, SqliteGraphStore>();
  private readonly states = new Map<string, RepoIndexState>();
  private readonly inFlight = new Map<string, Promise<EnsureIndexedResult>>();

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? join(tmpdir(), "agent-harness-code-graph");
  }

  private stepState(key: string, rootPath: string, event: RepoIndexEvent): RepoIndexState {
    const prev = this.states.get(key) ?? newRepoIndex(rootPath);
    const next = reduceRepoIndex(prev, event).state;
    this.states.set(key, next);
    return next;
  }

  resolveTargetRepo(targets: readonly RepoTarget[], requestedRepo?: string, op: string = CodeGraphOp.Explore): ResolvedTargetResult {
    const deduped: RepoTarget[] = [];
    const seenKeys = new Set<string>();
    const usedNames = new Set<string>();

    for (const raw of targets) {
      if (!raw.rootPath) continue;
      let resolvedPath: string;
      try {
        resolvedPath = realpathSync(resolve(raw.rootPath));
        if (!statSync(resolvedPath).isDirectory() || isFilesystemRoot(resolvedPath)) continue;
      } catch {
        continue;
      }
      const key = normalizeRootKey(resolvedPath);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      let name = (raw.name || basename(resolvedPath) || "repo").trim();
      if (usedNames.has(name.toLowerCase())) {
        name = `${name}-${deduped.length + 1}`;
      }
      usedNames.add(name.toLowerCase());
      deduped.push({ name, rootPath: resolvedPath });
    }

    if (deduped.length === 0) {
      return {
        ok: false,
        guidance: formatGuidanceOutput({
          op,
          reason: "no_workspace_roots",
          message: "No reachable workspace repository directories are mounted for code_graph.",
        }),
      };
    }

    if (!requestedRepo || !requestedRepo.trim()) {
      return { ok: true, target: deduped[0]! };
    }

    const needle = requestedRepo.trim().toLowerCase();
    const availableNames = deduped.map((t) => t.name);
    const exact = deduped.filter(
      (t) => t.name.toLowerCase() === needle || basename(t.rootPath).toLowerCase() === needle,
    );
    if (exact.length === 1) return { ok: true, target: exact[0]! };

    const partial = deduped.filter(
      (t) => t.name.toLowerCase().includes(needle) || t.rootPath.replaceAll("\\", "/").toLowerCase().includes(needle),
    );
    if (partial.length === 1) return { ok: true, target: partial[0]! };

    return {
      ok: false,
      guidance: formatGuidanceOutput({
        op,
        reason: partial.length > 1 ? "ambiguous_repo" : "unknown_repo",
        availableRepos: availableNames,
        message: `Repository "${requestedRepo}" did not match a single workspace root. Available repos: ${availableNames.join(", ")}.`,
      }),
    };
  }

  private getOrOpenStore(familyId: string): SqliteGraphStore {
    let store = this.stores.get(familyId);
    if (!store) {
      const dbPath = join(this.dataDir, "families", `${familyId}.sqlite`);
      store = new SqliteGraphStore(dbPath);
      this.stores.set(familyId, store);
    }
    return store;
  }

  private detectDirtyPaths(store: SqliteGraphStore, checkoutId: string, rootPath: string): readonly string[] {
    const dirty: string[] = [];
    for (const row of store.listCheckoutFiles(checkoutId)) {
      const full = join(rootPath, row.relPath);
      try {
        const st = statSync(full);
        if (st.size !== row.sizeBytes || Math.trunc(st.mtimeMs) !== row.mtimeMs) {
          dirty.push(row.relPath);
        }
      } catch {
        dirty.push(row.relPath);
      }
      if (dirty.length >= 25) break;
    }
    return dirty;
  }

  /**
   * One build per root at a time: a caller that arrives while a build runs awaits that build.
   * A forced refresh waits for the running build, then runs its own.
   */
  ensureIndexed(rootPath: string, forceRefresh = false): Promise<EnsureIndexedResult> {
    const key = normalizeRootKey(rootPath);
    const prior = this.inFlight.get(key);
    if (prior && !forceRefresh) return prior;
    const run = (async (): Promise<EnsureIndexedResult> => {
      if (prior) await prior.catch(() => undefined);
      return this.ensureIndexedNow(rootPath, forceRefresh);
    })();
    const clear = (): void => {
      if (this.inFlight.get(key) === run) this.inFlight.delete(key);
    };
    this.inFlight.set(key, run);
    run.then(clear, clear);
    return run;
  }

  private async ensureIndexedNow(rootPath: string, forceRefresh: boolean): Promise<EnsureIndexedResult> {
    const key = normalizeRootKey(rootPath);
    const identity = await gitCheckoutIdentity(rootPath);
    const store = this.getOrOpenStore(identity.familyId);
    let state = this.states.get(key) ?? newRepoIndex(rootPath);
    this.states.set(key, state);

    const existingSnap = store.getSnapshot(identity.checkoutId);
    if (!canServeGraph(state) && existingSnap && !forceRefresh) {
      const gen = state.generation + 1;
      this.stepState(key, rootPath, { kind: RepoIndexEventKind.BuildRequested, generation: gen, at: Date.now() });
      state = this.stepState(key, rootPath, { kind: RepoIndexEventKind.BuildSucceeded, generation: gen, snapshot: existingSnap });
    }

    if (!canServeGraph(state) || forceRefresh) {
      const gen = state.generation + 1;
      this.stepState(key, rootPath, { kind: RepoIndexEventKind.BuildRequested, generation: gen, at: Date.now() });
      try {
        const res = await store.indexCheckout({
          rootPath,
          checkoutId: identity.checkoutId,
          extractorVersion: EXTRACTOR_VERSION,
          extract: extractFile,
          synthesizers: HARNESS_SYNTHESIZERS,
        });
        state = this.stepState(key, rootPath, { kind: RepoIndexEventKind.BuildSucceeded, generation: gen, snapshot: res.snapshot });
        return { store, checkoutId: identity.checkoutId, state, snapshot: res.snapshot };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        this.stepState(key, rootPath, { kind: RepoIndexEventKind.BuildFailed, generation: gen, reason });
        throw err;
      }
    }

    const snap = currentSnapshot(state)!;
    const headChanged = identity.headSha !== null && identity.headSha !== snap.headSha;
    const dirtyPaths = headChanged ? ["HEAD"] : this.detectDirtyPaths(store, identity.checkoutId, rootPath);

    if (dirtyPaths.length > 0) {
      const gen = state.generation + 1;
      this.stepState(key, rootPath, { kind: RepoIndexEventKind.DirtyDetected, generation: gen, paths: dirtyPaths, at: Date.now() });
      try {
        const res = await store.indexCheckout({
          rootPath,
          checkoutId: identity.checkoutId,
          extractorVersion: EXTRACTOR_VERSION,
          extract: extractFile,
          synthesizers: HARNESS_SYNTHESIZERS,
        });
        state = this.stepState(key, rootPath, { kind: RepoIndexEventKind.RefreshSucceeded, generation: gen, snapshot: res.snapshot });
        return { store, checkoutId: identity.checkoutId, state, snapshot: res.snapshot };
      } catch (err) {
        const warning = err instanceof Error ? err.message : String(err);
        state = this.stepState(key, rootPath, { kind: RepoIndexEventKind.RefreshFailed, generation: gen, warning });
      }
    }

    return { store, checkoutId: identity.checkoutId, state, snapshot: currentSnapshot(state) ?? snap };
  }

  async explore(
    targets: readonly RepoTarget[],
    input: { readonly query?: string; readonly repo?: string; readonly maxFiles?: number; readonly includeTests?: boolean },
  ): Promise<string> {
    const resolved = this.resolveTargetRepo(targets, input.repo, CodeGraphOp.Explore);
    if (!resolved.ok) return resolved.guidance;
    const query = (input.query ?? "").trim();
    if (!query) {
      return formatGuidanceOutput({
        op: CodeGraphOp.Explore,
        reason: "missing_query",
        message: 'Provide a non-empty `query` (symbol names, concepts, or `path/to/file.ts`) for `op: "explore"`, or use `op: "outline"`.',
      });
    }

    const { store, checkoutId, state, snapshot } = await this.ensureIndexed(resolved.target.rootPath);
    const tier = tierExploreBudget(snapshot.fileCount);
    const includeTests = input.includeTests ?? !tier.excludeTestsByDefault;
    const rwr = rankSubgraphWithRwr({ checkoutId, query, reader: store, includeTests });

    const seedIds = [...rwr.seedNodeIds].slice(0, 8);
    const spine = traceCallSpine({ checkoutId, endpointNodeIds: seedIds, reader: store });

    const dynamicBoundaries: DynamicBoundary[] = [];
    if (seedIds.length >= 2 && spine.hops.length === 0) {
      for (const seedNode of store.getNodesByIds(checkoutId, seedIds.slice(0, 5))) {
        const text = readDiskTextOrNull(join(resolved.target.rootPath, seedNode.relPath));
        if (!text) continue;
        const body = text.split("\n").slice(Math.max(0, seedNode.startLine - 1), seedNode.endLine).join("\n");
        dynamicBoundaries.push(
          ...scanDynamicBoundaries({
            relPath: seedNode.relPath,
            symbolName: seedNode.name,
            startLine: seedNode.startLine,
            bodyText: body,
          }),
        );
      }
    }

    const candidates = rwr.rankedFiles.map((c) => ({
      ...c,
      isSpine: c.isSpine || store.getNodesInFile(checkoutId, c.relPath).some((n) => spine.spineNodeIds.has(n.nodeId)),
    }));
    const allocations = allocateExploreBudget(candidates, tier, input.maxFiles);
    const candidateByPath = new Map(candidates.map((c) => [c.relPath, c]));

    const renderFiles: ExploreFileRenderInput[] = allocations.map((allocation) => {
      const candidate = candidateByPath.get(allocation.relPath)!;
      const indexedFile = store.getCheckoutFile(checkoutId, allocation.relPath);
      const diskText = readDiskTextOrNull(join(resolved.target.rootPath, allocation.relPath));
      const freshness = classifyFileFreshness({
        relPath: allocation.relPath,
        indexedSha256: indexedFile?.contentSha256 ?? null,
        diskText,
      });
      const symbols = store.getNodesInFile(checkoutId, allocation.relPath).filter((s) => s.kind !== SymbolKind.Module);
      return { candidate, allocation, freshness, symbols };
    });

    return formatExploreOutput({
      state: state.phase,
      repo: resolved.target.name,
      ...(snapshot.headSha === null ? {} : { headSha: snapshot.headSha }),
      query,
      files: renderFiles,
      spineHops: spine.hops,
      dynamicBoundaries,
    });
  }

  async impact(
    targets: readonly RepoTarget[],
    input: {
      readonly target?: string;
      readonly diffScope?: DiffScope;
      readonly repo?: string;
      readonly depth?: number;
      readonly includeHeuristic?: boolean;
    },
  ): Promise<string> {
    const resolved = this.resolveTargetRepo(targets, input.repo, CodeGraphOp.Impact);
    if (!resolved.ok) return resolved.guidance;

    const { store, checkoutId, state, snapshot } = await this.ensureIndexed(resolved.target.rootPath);
    const matchedNodes = new Map<string, SymbolNodeRow>();
    const rawTarget = (input.target ?? "").trim();
    const targetLabel = rawTarget || `diff:${input.diffScope ?? DiffScope.Unstaged}`;

    if (rawTarget) {
      if (rawTarget.includes("::")) {
        const [fileHint, sym] = rawTarget.split("::");
        for (const n of sym ? store.findNodesByExactName(checkoutId, sym) : []) {
          if (!fileHint || n.relPath.endsWith(fileHint.replaceAll("\\", "/"))) matchedNodes.set(n.nodeId, n);
        }
      } else {
        for (const n of store.findNodesByExactName(checkoutId, rawTarget)) matchedNodes.set(n.nodeId, n);
        if (matchedNodes.size === 0) {
          for (const n of store.getNodesInFile(checkoutId, rawTarget.replaceAll("\\", "/"))) {
            if (n.kind !== SymbolKind.Module) matchedNodes.set(n.nodeId, n);
          }
        }
      }
    } else {
      const hunks = await parseGitDiffHunks(resolved.target.rootPath, input.diffScope ?? DiffScope.Unstaged);
      for (const [relPath, ranges] of hunks) {
        for (const node of store.getNodesInFile(checkoutId, relPath)) {
          if (node.kind === SymbolKind.Module) continue;
          if (ranges.some(([s, e]) => node.startLine <= e && node.endLine >= s)) {
            matchedNodes.set(node.nodeId, node);
          }
        }
      }
    }

    const targetList = [...matchedNodes.values()];
    if (targetList.length === 0) {
      return formatGuidanceOutput({
        op: CodeGraphOp.Impact,
        reason: "target_not_found",
        message: `No indexed symbols matched "${targetLabel}" in repo "${resolved.target.name}". Pass \`target: "SymbolName"\`, \`target: "path/file.ts::SymbolName"\`, or \`diff_scope\`.`,
      });
    }

    const targetIds = targetList.map((n) => n.nodeId);
    const blast = computeBlastRadius({
      checkoutId,
      targetNodeIds: targetIds,
      reader: store,
      depth: input.depth,
      includeHeuristic: input.includeHeuristic,
    });

    const dynamicBoundaries: DynamicBoundary[] = [];
    let allTargetsFresh = true;
    const knownLines = new Set<string>();

    for (const node of targetList.slice(0, 6)) {
      const cf = store.getCheckoutFile(checkoutId, node.relPath);
      const diskText = readDiskTextOrNull(join(resolved.target.rootPath, node.relPath));
      const freshness = classifyFileFreshness({
        relPath: node.relPath,
        indexedSha256: cf?.contentSha256 ?? null,
        diskText,
      });
      if (freshness.kind !== FileFreshnessKind.Fresh) allTargetsFresh = false;
      for (let ln = node.startLine; ln <= node.endLine; ln++) knownLines.add(`${node.relPath}:${ln}`);
      if (diskText) {
        const body = diskText.split("\n").slice(Math.max(0, node.startLine - 1), node.endLine).join("\n");
        dynamicBoundaries.push(
          ...scanDynamicBoundaries({ relPath: node.relPath, symbolName: node.name, startLine: node.startLine, bodyText: body }),
        );
      }
    }

    for (const edge of store.getEdgesForNodes(checkoutId, targetIds, "incoming")) {
      const src = store.getNodesByIds(checkoutId, [edge.sourceId])[0];
      if (src) {
        if (edge.callLine > 0) knownLines.add(`${src.relPath}:${edge.callLine}`);
        for (let ln = src.startLine; ln <= src.endLine; ln++) knownLines.add(`${src.relPath}:${ln}`);
      }
    }

    const rgResiduals: RgResidualHit[] = [];
    const seenRg = new Set<string>();
    for (const symName of [...new Set(targetList.map((t) => t.name))].slice(0, 3)) {
      for (const hit of await runRgResidualCheck({
        rootPath: resolved.target.rootPath,
        symbolName: symName,
        knownFilesAndLines: knownLines,
        maxHits: 15,
      })) {
        const key = `${hit.relPath}:${hit.line}`;
        if (!seenRg.has(key)) {
          seenRg.add(key);
          rgResiduals.push(hit);
        }
      }
    }

    const missedCount = store.getMissedFiles(checkoutId).length;
    const staticCallerCount =
      blast.production.length + blast.routesAndEvents.length + blast.directTests.length + blast.indirectTests.length;
    const unresolvedRefs = store.getUnresolvedRefs(checkoutId, { fromNodeIds: targetIds });
    const certainty = classifyCallerCertainty({
      targetIndexed: true,
      indexReady: canServeGraph(state),
      targetFileFresh: allTargetsFresh,
      staticCallerCount,
      unresolvedBoundaryCount: dynamicBoundaries.length + unresolvedRefs.length,
      missedScopeCount: missedCount,
      rgResidualCount: rgResiduals.length,
    });

    return formatImpactOutput({
      state: state.phase,
      repo: resolved.target.name,
      ...(snapshot.headSha === null ? {} : { headSha: snapshot.headSha }),
      targetLabel,
      targets: targetList,
      blast,
      certainty,
      dynamicBoundaries,
      rgResiduals,
      missedCount,
    });
  }

  async outline(
    targets: readonly RepoTarget[],
    input: { readonly path?: string; readonly repo?: string; readonly maxDepth?: number },
  ): Promise<string> {
    const resolved = this.resolveTargetRepo(targets, input.repo, CodeGraphOp.Outline);
    if (!resolved.ok) return resolved.guidance;

    const { store, checkoutId, state, snapshot } = await this.ensureIndexed(resolved.target.rootPath);
    const cleanPrefix = (input.path ?? "").replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
    const allFiles = store.listCheckoutFiles(checkoutId, cleanPrefix || undefined);

    const depthFiltered =
      input.maxDepth !== undefined && input.maxDepth > 0
        ? allFiles.filter((f) => {
            const suffix = cleanPrefix && f.relPath.startsWith(`${cleanPrefix}/`) ? f.relPath.slice(cleanPrefix.length + 1) : f.relPath;
            return suffix.split("/").length <= input.maxDepth!;
          })
        : allFiles;

    const shown = depthFiltered.slice(0, 40);
    const items: OutlineFileItem[] = shown.map((file) => {
      const nodes = store.getNodesInFile(checkoutId, file.relPath);
      const nodeIds = nodes.map((n) => n.nodeId);
      const incoming = store.getEdgesForNodes(checkoutId, nodeIds, "incoming");
      const callerNodes = store.getNodesByIds(
        checkoutId,
        incoming.map((e) => e.sourceId),
      );
      const importerFiles = new Set<string>();
      for (const caller of callerNodes) {
        if (caller.relPath !== file.relPath) importerFiles.add(caller.relPath);
      }
      const visibleSymbols = nodes.filter((n) => n.kind !== SymbolKind.Module);
      return {
        relPath: file.relPath,
        language: file.language,
        importerCount: importerFiles.size,
        symbols: visibleSymbols,
      };
    });

    return formatOutlineOutput({
      state: state.phase,
      repo: resolved.target.name,
      ...(snapshot.headSha === null ? {} : { headSha: snapshot.headSha }),
      pathPrefix: cleanPrefix || ".",
      files: items,
      omittedFiles: Math.max(0, depthFiltered.length - shown.length),
    });
  }

  async status(
    targets: readonly RepoTarget[],
    input: { readonly repo?: string; readonly checkPaths?: readonly string[] },
  ): Promise<string> {
    const resolved = this.resolveTargetRepo(targets, input.repo, CodeGraphOp.Status);
    if (!resolved.ok) return resolved.guidance;

    const { store, checkoutId, state } = await this.ensureIndexed(resolved.target.rootPath);
    const liveIdentity = await gitCheckoutIdentity(resolved.target.rootPath);
    const missedFiles = store.getMissedFiles(checkoutId, input.checkPaths);

    return formatStatusOutput({
      repo: resolved.target.name,
      rootPath: resolved.target.rootPath.replaceAll("\\", "/"),
      indexState: state,
      liveHeadSha: liveIdentity.headSha,
      missedFiles,
      checkedPaths: input.checkPaths,
    });
  }

  dispose(): void {
    for (const store of this.stores.values()) {
      try {
        store.close();
      } catch {
        // ignore close error during teardown
      }
    }
    this.stores.clear();
  }
}
