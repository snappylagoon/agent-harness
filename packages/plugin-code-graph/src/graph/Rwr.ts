import { EdgeKind, EdgeProvenance } from "../Names";
import type {
  CheckoutFileRow,
  ExploreFileCandidate,
  LineSpan,
  SymbolEdgeRow,
  SymbolNodeRow,
} from "../Types";

export interface IGraphQueryReader {
  findNodesByExactName(checkoutId: string, name: string): readonly SymbolNodeRow[];
  getNodesInFile(checkoutId: string, relPath: string): readonly SymbolNodeRow[];
  getNodesByIds(checkoutId: string, nodeIds: readonly string[]): readonly SymbolNodeRow[];
  getEdgesForNodes(
    checkoutId: string,
    nodeIds: readonly string[],
    direction: "outgoing" | "incoming" | "both",
  ): readonly SymbolEdgeRow[];
  searchFts(
    checkoutId: string,
    tokens: readonly string[],
    limit?: number,
  ): readonly { readonly node: SymbolNodeRow; readonly bm25Score: number }[];
  expandNameSegments(checkoutId: string, segments: readonly string[], limit?: number): readonly string[];
  listCheckoutFiles(checkoutId: string, prefix?: string): readonly CheckoutFileRow[];
}

export interface PinnedFileTarget {
  readonly relPath: string;
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface ParsedExploreQuery {
  readonly pinnedFiles: readonly PinnedFileTarget[];
  readonly qualifiedSymbols: readonly string[];
  readonly preciseIdentifiers: readonly string[];
  readonly bareWords: readonly string[];
  readonly mentionsTests: boolean;
}

export interface RankedSymbolNode {
  readonly node: SymbolNodeRow;
  readonly score: number;
}

export interface RwrRankResult {
  readonly rankedNodes: readonly RankedSymbolNode[];
  readonly rankedFiles: readonly ExploreFileCandidate[];
  readonly seedNodeIds: ReadonlySet<string>;
  readonly inducedEdges: readonly SymbolEdgeRow[];
}

const STOPWORDS: ReadonlySet<string> = new Set([
  "the", "how", "does", "what", "where", "when", "with", "from", "into", "this", "that",
  "for", "and", "are", "was", "were", "will", "can", "could", "should", "would", "which",
  "who", "whom", "whose", "why", "about", "have", "has", "had", "not", "but", "all", "any",
  "some", "such", "than", "then", "there", "their", "they", "them", "these", "those", "each",
  "other", "more", "most", "only", "own", "same", "very", "just", "also", "show", "find",
]);

const KNOWN_FILE_EXT = /^(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|cs|rb|php|sql|md|json|yaml|yml)$/i;

function splitIdentifierSegments(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .map((s) => s.toLowerCase())
    .filter((s) => s.length >= 2);
}

function tokensMatchStem(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && a.endsWith("s") && a.slice(0, -1) === b) return true;
  if (b.length >= 4 && b.endsWith("s") && b.slice(0, -1) === a) return true;
  return false;
}

export function parseExploreQuery(rawQuery: string): ParsedExploreQuery {
  const pinnedFiles: PinnedFileTarget[] = [];
  const qualifiedSymbols: string[] = [];
  const preciseIdentifiers: string[] = [];
  const bareWords: string[] = [];
  const seen = new Set<string>();

  const rawTokens = rawQuery.match(/[A-Za-z0-9_./:-]+/g) ?? [];
  for (const rawTok of rawTokens) {
    const tok = rawTok.replace(/^[.:/]+|[.:]+$/g, "");
    if (!tok) continue;

    if (tok.includes("::")) {
      if (!seen.has(`q:${tok}`)) {
        seen.add(`q:${tok}`);
        qualifiedSymbols.push(tok);
      }
      continue;
    }

    const fileMatch = /^([A-Za-z0-9_./-]+\.([A-Za-z0-9]+))(?::(\d+)(?:-(\d+))?)?$/.exec(tok);
    if (fileMatch) {
      const candidatePath = fileMatch[1]!.replace(/^\.\//, "");
      const ext = fileMatch[2]!;
      if (candidatePath.includes("/") || KNOWN_FILE_EXT.test(ext)) {
        const startLine = fileMatch[3] ? Number(fileMatch[3]) : undefined;
        const endLine = fileMatch[4] ? Number(fileMatch[4]) : startLine;
        pinnedFiles.push({ relPath: candidatePath, startLine, endLine });
        continue;
      }
    }

    if (/^[A-Za-z_$][A-Za-z0-9_$]*\.[A-Za-z_$][A-Za-z0-9_$.]*$/.test(tok)) {
      if (!seen.has(`q:${tok}`)) {
        seen.add(`q:${tok}`);
        qualifiedSymbols.push(tok);
      }
      continue;
    }

    for (const part of tok.split(/[/:.-]+/)) {
      if (!part) continue;
      const lower = part.toLowerCase();
      const isCamelOrPascal =
        /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(part) ||
        /^[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*$/.test(part) ||
        (/^[A-Z][a-z]{2,}$/.test(part) && !STOPWORDS.has(lower));
      const isSnake =
        /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(part) ||
        /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(part);

      if (isCamelOrPascal || isSnake) {
        if (!seen.has(`p:${part}`)) {
          seen.add(`p:${part}`);
          preciseIdentifiers.push(part);
        }
      } else if (/^[a-z]{3,}$/.test(lower) && !STOPWORDS.has(lower)) {
        if (!seen.has(`b:${lower}`)) {
          seen.add(`b:${lower}`);
          bareWords.push(lower);
        }
      }
    }
  }

  return {
    pinnedFiles,
    qualifiedSymbols,
    preciseIdentifiers,
    bareWords,
    mentionsTests: /\b(tests?|specs?|bdd|mock|fixture)\b/i.test(rawQuery),
  };
}

export function coNamedInFile(
  matchedWord: string,
  relPath: string,
  fileNodes: readonly SymbolNodeRow[],
  allQueryTokens: readonly string[],
): boolean {
  const matchedLower = matchedWord.toLowerCase();
  const others = allQueryTokens.filter((t) => !tokensMatchStem(t, matchedLower));
  if (others.length === 0) return true;

  const fileTerms = splitIdentifierSegments(relPath);
  for (const node of fileNodes) {
    fileTerms.push(node.nameLower, ...splitIdentifierSegments(node.name));
  }
  return others.some((other) => fileTerms.some((term) => tokensMatchStem(other, term)));
}

function edgeWalkWeight(edge: SymbolEdgeRow): number {
  let base = 0.5 * edge.confidence;
  if (
    edge.kind === EdgeKind.Calls ||
    edge.kind === EdgeKind.RoutesTo ||
    edge.kind === EdgeKind.Implements ||
    edge.kind === EdgeKind.Extends
  ) {
    base = 1.0 * edge.confidence;
  } else if (
    edge.kind === EdgeKind.Imports ||
    edge.kind === EdgeKind.ReExports ||
    edge.kind === EdgeKind.References
  ) {
    base = 0.6 * edge.confidence;
  }
  return edge.provenance === EdgeProvenance.Heuristic ? base * 0.5 : base;
}

export function detectSkeletonOnlyFiles(
  rawQuery: string,
  nodesById: ReadonlyMap<string, SymbolNodeRow>,
  edges: readonly SymbolEdgeRow[],
  fileScores: ReadonlyMap<string, number>,
): ReadonlySet<string> {
  const queryLower = rawQuery.toLowerCase();
  const implFilesByTarget = new Map<string, Set<string>>();

  for (const edge of edges) {
    if (edge.kind !== EdgeKind.Implements && edge.kind !== EdgeKind.Extends) continue;
    const src = nodesById.get(edge.sourceId);
    if (!src) continue;
    const baseName = (src.relPath.split("/").pop() ?? "").replace(/\.[^.]+$/, "").toLowerCase();
    if (queryLower.includes(src.nameLower) || (baseName.length >= 3 && queryLower.includes(baseName))) {
      continue;
    }
    let bucket = implFilesByTarget.get(edge.targetId);
    if (!bucket) {
      bucket = new Set<string>();
      implFilesByTarget.set(edge.targetId, bucket);
    }
    bucket.add(src.relPath);
  }

  const skeletonFiles = new Set<string>();
  for (const siblingPaths of implFilesByTarget.values()) {
    if (siblingPaths.size < 3) continue;
    const ordered = [...siblingPaths].sort(
      (a, b) => (fileScores.get(b) ?? 0) - (fileScores.get(a) ?? 0) || a.localeCompare(b),
    );
    for (let i = 1; i < ordered.length; i++) {
      skeletonFiles.add(ordered[i]!);
    }
  }
  return skeletonFiles;
}

export function rankSubgraphWithRwr(options: {
  readonly checkoutId: string;
  readonly query: string;
  readonly reader: IGraphQueryReader;
  readonly includeTests?: boolean;
  readonly maxSeedNodes?: number;
  readonly iterations?: number;
  readonly alpha?: number;
}): RwrRankResult {
  const { checkoutId, query, reader } = options;
  const maxSeedNodes = options.maxSeedNodes ?? 40;
  const iterations = options.iterations ?? 25;
  const alpha = options.alpha ?? 0.25;
  const parsed = parseExploreQuery(query);
  const keepTests = Boolean(options.includeTests || parsed.mentionsTests);

  const allQueryTokens = [
    ...parsed.preciseIdentifiers.flatMap(splitIdentifierSegments),
    ...parsed.qualifiedSymbols.flatMap(splitIdentifierSegments),
    ...parsed.bareWords,
  ];
  const fileNodesCache = new Map<string, readonly SymbolNodeRow[]>();
  const getCachedFileNodes = (relPath: string): readonly SymbolNodeRow[] => {
    let cached = fileNodesCache.get(relPath);
    if (!cached) {
      cached = reader.getNodesInFile(checkoutId, relPath);
      fileNodesCache.set(relPath, cached);
    }
    return cached;
  };

  const nodeMap = new Map<string, SymbolNodeRow>();
  const seedWeights = new Map<string, number>();
  const topTierSeeds = new Set<string>();
  const addSeed = (node: SymbolNodeRow, weight: number, topTier: boolean): void => {
    nodeMap.set(node.nodeId, node);
    const prev = seedWeights.get(node.nodeId) ?? 0;
    if (weight > prev) seedWeights.set(node.nodeId, weight);
    if (topTier) topTierSeeds.add(node.nodeId);
  };

  for (const pin of parsed.pinnedFiles) {
    for (const node of getCachedFileNodes(pin.relPath)) {
      if (pin.startLine !== undefined && (node.endLine < pin.startLine || node.startLine > (pin.endLine ?? pin.startLine))) {
        continue;
      }
      addSeed(node, 1.0, true);
    }
  }

  for (const qual of parsed.qualifiedSymbols) {
    if (qual.includes("::")) {
      const [pathHint, symName] = qual.split("::");
      if (symName) {
        for (const node of reader.findNodesByExactName(checkoutId, symName)) {
          if (!pathHint || node.relPath.endsWith(pathHint)) addSeed(node, 1.0, true);
        }
      }
    } else {
      const tail = qual.split(".").pop()!;
      for (const node of reader.findNodesByExactName(checkoutId, tail)) {
        if (node.qualifiedName.endsWith(qual) || node.qualifiedName.includes(qual)) {
          addSeed(node, 1.0, true);
        }
      }
    }
  }

  for (const ident of parsed.preciseIdentifiers) {
    for (const node of reader.findNodesByExactName(checkoutId, ident)) {
      addSeed(node, 1.0, true);
    }
  }

  for (const word of parsed.bareWords) {
    for (const node of reader.findNodesByExactName(checkoutId, word)) {
      if (coNamedInFile(word, node.relPath, getCachedFileNodes(node.relPath), allQueryTokens)) {
        addSeed(node, 0.9, true);
      }
    }
  }

  const segInputs = [
    ...parsed.preciseIdentifiers.flatMap(splitIdentifierSegments),
    ...parsed.bareWords,
  ];
  if (segInputs.length > 0) {
    for (const expandedName of reader.expandNameSegments(checkoutId, segInputs, maxSeedNodes)) {
      const isPreciseMatch = parsed.preciseIdentifiers.some((p) =>
        expandedName.toLowerCase().includes(p.toLowerCase()),
      );
      for (const node of reader.findNodesByExactName(checkoutId, expandedName)) {
        if (isPreciseMatch || coNamedInFile(expandedName, node.relPath, getCachedFileNodes(node.relPath), allQueryTokens)) {
          addSeed(node, isPreciseMatch ? 0.6 : 0.5, false);
        }
      }
    }
  }

  const ftsTerms = [...parsed.preciseIdentifiers, ...parsed.bareWords];
  if (ftsTerms.length > 0) {
    const ftsHits = reader.searchFts(checkoutId, ftsTerms, maxSeedNodes);
    const maxBm25 = ftsHits.reduce((m, h) => Math.max(m, Math.abs(h.bm25Score)), 0) || 1;
    for (const hit of ftsHits) {
      const norm = Math.abs(hit.bm25Score) / maxBm25;
      const isCoNamed = coNamedInFile(hit.node.name, hit.node.relPath, getCachedFileNodes(hit.node.relPath), allQueryTokens);
      if (isCoNamed || topTierSeeds.size === 0) {
        addSeed(hit.node, (isCoNamed ? 0.4 : 0.04) * norm, false);
      }
    }
  }

  const sortedSeeds = [...seedWeights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxSeedNodes);
  if (sortedSeeds.length === 0) {
    return { rankedNodes: [], rankedFiles: [], seedNodeIds: new Set(), inducedEdges: [] };
  }

  const activeSeeds = new Map<string, number>(sortedSeeds);
  const seedNodeIds = new Set<string>(
    sortedSeeds.filter(([id, w]) => topTierSeeds.has(id) || w >= 0.35).map(([id]) => id),
  );
  if (seedNodeIds.size === 0) seedNodeIds.add(sortedSeeds[0]![0]);

  const edgeMap = new Map<string, SymbolEdgeRow>();
  const recordEdge = (e: SymbolEdgeRow): void => {
    edgeMap.set(`${e.sourceId}|${e.targetId}|${e.kind}|${e.callLine}`, e);
  };

  let frontier = [...activeSeeds.keys()];
  const visited = new Set<string>(frontier);
  for (let hop = 0; hop < 2 && frontier.length > 0; hop++) {
    const edges = reader.getEdgesForNodes(checkoutId, frontier, "both");
    const nextIds: string[] = [];
    for (const e of edges) {
      recordEdge(e);
      if (!visited.has(e.sourceId)) {
        visited.add(e.sourceId);
        nextIds.push(e.sourceId);
      }
      if (!visited.has(e.targetId)) {
        visited.add(e.targetId);
        nextIds.push(e.targetId);
      }
    }
    const missing = nextIds.filter((id) => !nodeMap.has(id));
    if (missing.length > 0) {
      for (const n of reader.getNodesByIds(checkoutId, missing)) nodeMap.set(n.nodeId, n);
    }
    frontier = nextIds;
  }

  const candidateFiles = new Set<string>();
  for (const n of nodeMap.values()) candidateFiles.add(n.relPath);
  for (const e of reader.getEdgesForNodes(checkoutId, [...seedNodeIds], "both")) {
    recordEdge(e);
    for (const endpoint of [e.sourceId, e.targetId]) {
      if (!nodeMap.has(endpoint)) {
        for (const n of reader.getNodesByIds(checkoutId, [endpoint])) {
          if (candidateFiles.has(n.relPath)) nodeMap.set(n.nodeId, n);
        }
      }
    }
  }

  const inducedEdges = [...edgeMap.values()].filter(
    (e) => nodeMap.has(e.sourceId) && nodeMap.has(e.targetId),
  );

  const ids = [...nodeMap.keys()];
  const indexById = new Map<string, number>(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const p0 = new Float64Array(n);
  let seedSum = 0;
  for (const [id, w] of activeSeeds) {
    const idx = indexById.get(id);
    if (idx !== undefined) {
      p0[idx] = w;
      seedSum += w;
    }
  }
  if (seedSum <= 0) {
    return { rankedNodes: [], rankedFiles: [], seedNodeIds, inducedEdges };
  }
  for (let i = 0; i < n; i++) p0[i]! /= seedSum;

  const adj: Array<Array<{ readonly to: number; readonly w: number }>> = Array.from({ length: n }, () => []);
  const deg = new Float64Array(n);
  for (const edge of inducedEdges) {
    const u = indexById.get(edge.sourceId);
    const v = indexById.get(edge.targetId);
    if (u === undefined || v === undefined || u === v) continue;
    const w = edgeWalkWeight(edge);
    adj[u]!.push({ to: v, w });
    adj[v]!.push({ to: u, w });
    deg[u]! += w;
    deg[v]! += w;
  }

  let cur = Float64Array.from(p0);
  for (let step = 0; step < iterations; step++) {
    const next = new Float64Array(n);
    for (let i = 0; i < n; i++) next[i] = alpha * p0[i]!;
    for (let u = 0; u < n; u++) {
      const d = deg[u]!;
      if (d <= 0) continue;
      const share = ((1 - alpha) * cur[u]!) / d;
      for (const { to, w } of adj[u]!) {
        next[to]! += share * w;
      }
    }
    cur = next;
  }

  const fileMeta = new Map<string, CheckoutFileRow>();
  for (const row of reader.listCheckoutFiles(checkoutId)) fileMeta.set(row.relPath, row);

  const rankedNodes: RankedSymbolNode[] = ids
    .map((id, idx) => {
      const node = nodeMap.get(id)!;
      const meta = fileMeta.get(node.relPath);
      let mult = 1.0;
      if (meta?.isGenerated) mult *= 0.3;
      if (meta?.isTest && !keepTests) mult *= 0.4;
      return { node, score: cur[idx]! * mult };
    })
    .sort((a, b) => b.score - a.score || a.node.relPath.localeCompare(b.node.relPath) || a.node.startLine - b.node.startLine);

  const nodesByFile = new Map<string, RankedSymbolNode[]>();
  for (const item of rankedNodes) {
    let list = nodesByFile.get(item.node.relPath);
    if (!list) {
      list = [];
      nodesByFile.set(item.node.relPath, list);
    }
    list.push(item);
  }

  const fileScores = new Map<string, number>();
  for (const [relPath, items] of nodesByFile) {
    let score = 0;
    for (let i = 0; i < items.length; i++) {
      const decay = i === 0 ? 1.0 : i < 4 ? 0.5 : 0.15;
      score += items[i]!.score * decay;
    }
    fileScores.set(relPath, score);
  }

  const skeletonFiles = detectSkeletonOnlyFiles(query, nodeMap, inducedEdges, fileScores);
  const rankedFiles: ExploreFileCandidate[] = [...nodesByFile.entries()]
    .map(([relPath, items]) => {
      const spans: LineSpan[] = [...items]
        .sort((a, b) => a.node.startLine - b.node.startLine)
        .map((it) => ({
          startLine: it.node.startLine,
          endLine: it.node.endLine,
          symbolName: it.node.name,
          isSpine: seedNodeIds.has(it.node.nodeId),
        }));
      return {
        relPath,
        score: fileScores.get(relPath) ?? 0,
        isSpine: items.some((it) => seedNodeIds.has(it.node.nodeId)),
        skeletonOnly: skeletonFiles.has(relPath),
        totalBytes: fileMeta.get(relPath)?.sizeBytes ?? 0,
        spans,
      };
    })
    .sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));

  return { rankedNodes, rankedFiles, seedNodeIds, inducedEdges };
}
