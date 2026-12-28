import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { holdsSecrets, SEARCH_SKIPPED } from "@agent-harness/plugin-sdk";
import { EdgeKind, EdgeProvenance, SymbolKind } from "../Names";
import type { CheckoutFileRow, RgResidualHit, SymbolEdgeRow, SymbolNodeRow } from "../Types";
import type { IGraphQueryReader } from "./Rwr";

export interface SpineHop {
  readonly from: SymbolNodeRow;
  readonly to: SymbolNodeRow;
  readonly edge: SymbolEdgeRow;
}

export interface CallSpineResult {
  readonly hops: readonly SpineHop[];
  readonly spineNodeIds: ReadonlySet<string>;
}

export interface BlastRadiusEntry {
  readonly node: SymbolNodeRow;
  readonly depth: number;
  readonly score: number;
  readonly callLine: number;
}

export interface BlastRadiusResult {
  readonly production: readonly BlastRadiusEntry[];
  readonly routesAndEvents: readonly BlastRadiusEntry[];
  readonly directTests: readonly BlastRadiusEntry[];
  readonly indirectTests: readonly BlastRadiusEntry[];
}

const SPINE_EDGE_KINDS: ReadonlySet<EdgeKind> = new Set([
  EdgeKind.Calls,
  EdgeKind.RoutesTo,
  EdgeKind.ReExports,
  EdgeKind.Implements,
  EdgeKind.Extends,
]);

const MAX_SPINE_FRONTIER = 2_000;

interface ParentLink {
  readonly prevId: string;
  readonly edge: SymbolEdgeRow;
  readonly depth: number;
}

function findBidirectionalSpineBetween(
  checkoutId: string,
  startId: string,
  goalId: string,
  maxHops: number,
  reader: IGraphQueryReader,
): readonly SymbolEdgeRow[] {
  if (startId === goalId) return [];

  const fwd = new Map<string, ParentLink | null>([[startId, null]]);
  const bwd = new Map<string, ParentLink | null>([[goalId, null]]);
  let fwdFrontier: string[] = [startId];
  let bwdFrontier: string[] = [goalId];
  let fwdDepth = 0;
  let bwdDepth = 0;

  const expandLayer = (
    frontier: readonly string[],
    ownVisited: Map<string, ParentLink | null>,
    otherVisited: ReadonlyMap<string, ParentLink | null>,
    nextDepth: number,
  ): { readonly nextFrontier: string[]; readonly meetId: string | null } => {
    const nextFrontier: string[] = [];
    const edges = reader.getEdgesForNodes(checkoutId, frontier, "both");
    const frontierSet = new Set(frontier);

    for (const edge of edges) {
      if (!SPINE_EDGE_KINDS.has(edge.kind) || edge.confidence < 0.5) continue;
      const uIn = frontierSet.has(edge.sourceId);
      const vIn = frontierSet.has(edge.targetId);
      if (!uIn && !vIn) continue;

      const pairs: Array<readonly [string, string]> = [];
      if (uIn) pairs.push([edge.sourceId, edge.targetId]);
      if (vIn) pairs.push([edge.targetId, edge.sourceId]);

      for (const [curr, neighbor] of pairs) {
        if (!ownVisited.has(neighbor)) {
          if (ownVisited.size + otherVisited.size >= MAX_SPINE_FRONTIER) continue;
          ownVisited.set(neighbor, { prevId: curr, edge, depth: nextDepth });
          if (otherVisited.has(neighbor)) {
            return { nextFrontier, meetId: neighbor };
          }
          nextFrontier.push(neighbor);
        }
      }
    }
    return { nextFrontier, meetId: null };
  };

  let meetNodeId: string | null = null;
  while (
    fwdFrontier.length > 0 &&
    bwdFrontier.length > 0 &&
    fwdDepth + bwdDepth < maxHops &&
    fwd.size + bwd.size < MAX_SPINE_FRONTIER
  ) {
    if (fwdFrontier.length <= bwdFrontier.length) {
      fwdDepth++;
      const res = expandLayer(fwdFrontier, fwd, bwd, fwdDepth);
      if (res.meetId) {
        meetNodeId = res.meetId;
        break;
      }
      fwdFrontier = res.nextFrontier;
    } else {
      bwdDepth++;
      const res = expandLayer(bwdFrontier, bwd, fwd, bwdDepth);
      if (res.meetId) {
        meetNodeId = res.meetId;
        break;
      }
      bwdFrontier = res.nextFrontier;
    }
  }

  if (!meetNodeId) return [];

  const leftEdges: SymbolEdgeRow[] = [];
  let cur: string | null = meetNodeId;
  while (cur) {
    const link: ParentLink | null = fwd.get(cur) ?? null;
    if (!link) break;
    leftEdges.push(link.edge);
    cur = link.prevId;
  }
  leftEdges.reverse();

  const rightEdges: SymbolEdgeRow[] = [];
  cur = meetNodeId;
  while (cur) {
    const link: ParentLink | null = bwd.get(cur) ?? null;
    if (!link) break;
    rightEdges.push(link.edge);
    cur = link.prevId;
  }

  return [...leftEdges, ...rightEdges];
}

export function traceCallSpine(options: {
  readonly checkoutId: string;
  readonly endpointNodeIds: readonly string[];
  readonly reader: IGraphQueryReader;
  readonly maxHops?: number;
}): CallSpineResult {
  const { checkoutId, reader } = options;
  const maxHops = options.maxHops ?? 7;
  const uniqueEndpoints = [...new Set(options.endpointNodeIds)];
  const spineIds = new Set<string>(uniqueEndpoints);

  if (uniqueEndpoints.length < 2 || maxHops < 1) {
    return { hops: [], spineNodeIds: spineIds };
  }

  const collectedEdges: SymbolEdgeRow[] = [];
  const seenEdgeKeys = new Set<string>();

  for (let i = 0; i < uniqueEndpoints.length - 1; i++) {
    for (let j = i + 1; j < uniqueEndpoints.length; j++) {
      const pathEdges = findBidirectionalSpineBetween(
        checkoutId,
        uniqueEndpoints[i]!,
        uniqueEndpoints[j]!,
        maxHops,
        reader,
      );
      for (const edge of pathEdges) {
        spineIds.add(edge.sourceId);
        spineIds.add(edge.targetId);
        const key = `${edge.sourceId}|${edge.targetId}|${edge.kind}|${edge.callLine}`;
        if (!seenEdgeKeys.has(key)) {
          seenEdgeKeys.add(key);
          collectedEdges.push(edge);
        }
      }
    }
  }

  if (collectedEdges.length === 0) {
    return { hops: [], spineNodeIds: spineIds };
  }

  const nodeMap = new Map<string, SymbolNodeRow>();
  for (const node of reader.getNodesByIds(checkoutId, [...spineIds])) {
    nodeMap.set(node.nodeId, node);
  }

  const hops: SpineHop[] = [];
  for (const edge of collectedEdges) {
    const from = nodeMap.get(edge.sourceId);
    const to = nodeMap.get(edge.targetId);
    if (from && to) hops.push({ from, to, edge });
  }

  return { hops, spineNodeIds: spineIds };
}

export function computeBlastRadius(options: {
  readonly checkoutId: string;
  readonly targetNodeIds: readonly string[];
  readonly reader: IGraphQueryReader;
  readonly depth?: number;
  readonly includeHeuristic?: boolean;
}): BlastRadiusResult {
  const { checkoutId, reader } = options;
  const prodDepth = Math.min(4, Math.max(1, options.depth ?? 2));
  const maxWalkDepth = Math.max(prodDepth, 3);
  const includeHeuristic = Boolean(options.includeHeuristic);

  const targetSet = new Set(options.targetNodeIds);
  if (targetSet.size === 0) {
    return { production: [], routesAndEvents: [], directTests: [], indirectTests: [] };
  }

  const fileMeta = new Map<string, CheckoutFileRow>();
  for (const f of reader.listCheckoutFiles(checkoutId)) fileMeta.set(f.relPath, f);

  interface HitMeta {
    readonly depth: number;
    readonly score: number;
    readonly callLine: number;
    readonly viaFramework: boolean;
  }

  const impacted = new Map<string, HitMeta>();
  let frontier = [...targetSet];

  for (let hop = 1; hop <= maxWalkDepth && frontier.length > 0; hop++) {
    const incoming = reader.getEdgesForNodes(checkoutId, frontier, "incoming");
    const nextFrontier: string[] = [];

    for (const edge of incoming) {
      if (edge.kind === EdgeKind.Contains || edge.kind === EdgeKind.Mentions) continue;
      if (hop > 1 && edge.provenance === EdgeProvenance.Heuristic && !includeHeuristic) continue;

      const callerId = edge.sourceId;
      if (targetSet.has(callerId)) continue;

      const score = (0.6 ** hop) * edge.confidence;
      const viaFramework = edge.provenance === EdgeProvenance.Framework;
      const prev = impacted.get(callerId);

      if (!prev) {
        impacted.set(callerId, { depth: hop, score, callLine: edge.callLine, viaFramework });
        nextFrontier.push(callerId);
      } else if (hop === prev.depth && (score > prev.score || (viaFramework && !prev.viaFramework))) {
        impacted.set(callerId, {
          depth: prev.depth,
          score: Math.max(prev.score, score),
          callLine: prev.callLine || edge.callLine,
          viaFramework: prev.viaFramework || viaFramework,
        });
      }
    }
    frontier = nextFrontier;
  }

  const nodesById = new Map<string, SymbolNodeRow>();
  for (const n of reader.getNodesByIds(checkoutId, [...impacted.keys()])) {
    nodesById.set(n.nodeId, n);
  }

  const production: BlastRadiusEntry[] = [];
  const routesAndEvents: BlastRadiusEntry[] = [];
  const directTests: BlastRadiusEntry[] = [];
  const indirectTests: BlastRadiusEntry[] = [];

  for (const [nodeId, meta] of impacted) {
    const node = nodesById.get(nodeId);
    if (!node) continue;
    const isTestFile = Boolean(fileMeta.get(node.relPath)?.isTest) || /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[^.]+$/i.test(node.relPath);
    const entry: BlastRadiusEntry = {
      node,
      depth: meta.depth,
      score: meta.score,
      callLine: meta.callLine,
    };

    if (isTestFile) {
      if (meta.depth === 1) directTests.push(entry);
      else indirectTests.push(entry);
    } else if (meta.depth <= prodDepth) {
      if (node.kind === SymbolKind.Route || meta.viaFramework) {
        routesAndEvents.push(entry);
      } else {
        production.push(entry);
      }
    }
  }

  const byScoreThenPath = (a: BlastRadiusEntry, b: BlastRadiusEntry): number =>
    a.depth - b.depth || b.score - a.score || a.node.relPath.localeCompare(b.node.relPath) || a.callLine - b.callLine;

  production.sort(byScoreThenPath);
  routesAndEvents.sort(byScoreThenPath);
  directTests.sort(byScoreThenPath);
  indirectTests.sort(byScoreThenPath);

  return { production, routesAndEvents, directTests, indirectTests };
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toPosixRelPath(rootPath: string, candidatePath: string): string {
  const rel = candidatePath.startsWith(rootPath)
    ? relative(rootPath, candidatePath)
    : candidatePath;
  return rel.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isSkippedPath(relPath: string, skippedDirs: ReadonlySet<string>): boolean {
  const parts = relPath.split("/");
  for (let i = 0; i < parts.length - 1; i++) {
    if (skippedDirs.has(parts[i]!)) return true;
  }
  return holdsSecrets(relPath);
}

const yieldToLoop = () => new Promise<void>((done) => setImmediate(done));
const YIELD_AFTER_MS = 20;
const RG_TIMEOUT_MS = 4000;
const RG_MAX_BUFFER = 4 * 1024 * 1024;

interface RgRun {
  readonly ok: boolean;
  readonly status: number | null;
  readonly stdout: string;
}

/** Runs rg without blocking the loop; any error, timeout or output over the cap is `ok: false`. */
function runRg(command: string, args: readonly string[], cwd: string): Promise<RgRun> {
  return new Promise<RgRun>((resolve) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let size = 0;
    let child: ReturnType<typeof spawn>;
    const finish = (run: RgRun): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(run);
    };
    const fail = (): void => {
      finish({ ok: false, status: null, stdout: "" });
      try {
        child?.kill();
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(fail, RG_TIMEOUT_MS);
    try {
      child = spawn(command, [...args], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      finish({ ok: false, status: null, stdout: "" });
      return;
    }
    child.on("error", fail);
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > RG_MAX_BUFFER) {
        fail();
        return;
      }
      chunks.push(chunk);
    });
    child.on("close", (code) => {
      finish({ ok: true, status: code, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

async function scanResidualFallback(
  rootPath: string,
  wordRegex: RegExp,
  skippedDirs: ReadonlySet<string>,
  knownFilesAndLines: ReadonlySet<string>,
  maxHits: number,
): Promise<RgResidualHit[]> {
  const hits: RgResidualHit[] = [];
  const stack: string[] = [rootPath];
  let sliceStart = performance.now();

  while (stack.length > 0 && hits.length < maxHits) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (hits.length >= maxHits) break;
      if (performance.now() - sliceStart >= YIELD_AFTER_MS) {
        await yieldToLoop();
        sliceStart = performance.now();
      }
      const fullPath = join(dir, entry.name);
      const relPath = toPosixRelPath(rootPath, fullPath);
      if (entry.isDirectory()) {
        if (!skippedDirs.has(entry.name) && !entry.name.startsWith(".git")) {
          stack.push(fullPath);
        }
        continue;
      }
      if (!entry.isFile() || isSkippedPath(relPath, skippedDirs)) continue;
      let text: string;
      try {
        const buf = readFileSync(fullPath);
        if (buf.length > 1_048_576 || buf.includes(0)) continue;
        text = buf.toString("utf8");
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (let idx = 0; idx < lines.length && hits.length < maxHits; idx++) {
        const lineText = lines[idx]!;
        if (!wordRegex.test(lineText)) continue;
        const lineNo = idx + 1;
        if (knownFilesAndLines.has(`${relPath}:${lineNo}`)) continue;
        hits.push({ relPath, line: lineNo, snippet: lineText.trim().slice(0, 160) });
      }
    }
  }
  return hits;
}

export async function runRgResidualCheck(options: {
  readonly rootPath: string;
  readonly symbolName: string;
  readonly language?: string;
  readonly knownFilesAndLines: ReadonlySet<string>;
  readonly maxHits?: number;
  /** The rg executable. Tests pass a missing one, or null to skip rg, to reach the fallback scan. */
  readonly rgCommand?: string | null;
}): Promise<readonly RgResidualHit[]> {
  const { rootPath, symbolName, knownFilesAndLines } = options;
  const maxHits = options.maxHits ?? 20;
  if (!symbolName.trim() || maxHits <= 0) return [];

  const skippedDirs = new Set<string>(Array.from(SEARCH_SKIPPED));
  const escaped = escapeRegExp(symbolName);
  const wordRegex = new RegExp(`(?:^|[^A-Za-z0-9_$])${escaped}(?:$|[^A-Za-z0-9_$])`);

  const rgArgs: string[] = [
    "--line-number",
    "--no-heading",
    "--color=never",
    "--no-ignore-vcs",
    "-w",
  ];
  for (const dir of skippedDirs) {
    rgArgs.push("--glob", `!**/${dir}/**`);
  }
  rgArgs.push("-e", escaped, ".");

  const rgCommand = options.rgCommand === undefined ? "rg" : options.rgCommand;
  const res: RgRun = rgCommand === null
    ? { ok: false, status: null, stdout: "" }
    : await runRg(rgCommand, rgArgs, rootPath);

  if (!res.ok || (res.status !== 0 && res.status !== 1)) {
    return scanResidualFallback(rootPath, wordRegex, skippedDirs, knownFilesAndLines, maxHits);
  }
  if (res.status === 1 || !res.stdout) return [];

  const hits: RgResidualHit[] = [];
  for (const rawLine of res.stdout.split(/\r?\n/)) {
    if (!rawLine || hits.length >= maxHits) continue;
    const match = /^(.+?):(\d+):(.*)$/.exec(rawLine);
    if (!match) continue;
    const relPath = toPosixRelPath(rootPath, match[1]!);
    const lineNo = Number(match[2]);
    if (!Number.isFinite(lineNo) || isSkippedPath(relPath, skippedDirs)) continue;
    if (knownFilesAndLines.has(`${relPath}:${lineNo}`)) continue;
    hits.push({ relPath, line: lineNo, snippet: match[3]!.trim().slice(0, 160) });
  }

  return hits;
}
