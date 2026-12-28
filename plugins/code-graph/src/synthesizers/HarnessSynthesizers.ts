import { EdgeKind, EdgeProvenance, SymbolKind } from "../Names";
import type {
  GraphSynthesizer,
  SymbolEdgeRow,
  SymbolNodeRow,
  SynthesizerContext,
} from "../Types";

function buildLineStarts(text: string): readonly number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function offsetToLine(lineStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi + 1;
}

function indexNodesByFile(nodes: readonly SymbolNodeRow[]): ReadonlyMap<string, readonly SymbolNodeRow[]> {
  const byFile = new Map<string, SymbolNodeRow[]>();
  for (const node of nodes) {
    let list = byFile.get(node.relPath);
    if (!list) {
      list = [];
      byFile.set(node.relPath, list);
    }
    list.push(node);
  }
  for (const list of byFile.values()) {
    list.sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine) || a.startLine - b.startLine);
  }
  return byFile;
}

function resolveNodeAtLine(
  nodesByFile: ReadonlyMap<string, readonly SymbolNodeRow[]>,
  relPath: string,
  line: number,
): SymbolNodeRow | null {
  const list = nodesByFile.get(relPath);
  if (!list || list.length === 0) return null;

  let moduleFallback: SymbolNodeRow | null = null;
  for (const node of list) {
    if (node.kind === SymbolKind.Module) {
      moduleFallback ??= node;
      continue;
    }
    if (node.startLine <= line && line <= node.endLine) {
      return node;
    }
  }
  if (moduleFallback) return moduleFallback;

  let best = list[0]!;
  let bestDist = Math.min(Math.abs(best.startLine - line), Math.abs(best.endLine - line));
  for (let i = 1; i < list.length; i++) {
    const cand = list[i]!;
    const dist = Math.min(Math.abs(cand.startLine - line), Math.abs(cand.endLine - line));
    if (dist < bestDist) {
      best = cand;
      bestDist = dist;
    }
  }
  return best;
}

function extractBalancedCallSlices(
  text: string,
  calleePattern: RegExp,
): ReadonlyArray<{ readonly body: string; readonly startOffset: number }> {
  const results: Array<{ readonly body: string; readonly startOffset: number }> = [];
  const re = new RegExp(calleePattern.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const openIdx = match.index + match[0].length - 1;
    let depth = 1;
    let quote = 0;
    let i = openIdx + 1;
    while (i < text.length && depth > 0) {
      const ch = text.charCodeAt(i);
      if (quote !== 0) {
        if (ch === 92) i++;
        else if (ch === quote) quote = 0;
      } else if (ch === 34 || ch === 39 || ch === 96) {
        quote = ch;
      } else if (ch === 40) {
        depth++;
      } else if (ch === 41) {
        depth--;
      }
      i++;
    }
    results.push({ body: text.slice(openIdx + 1, i - 1), startOffset: openIdx + 1 });
  }
  return results;
}

function dedupeFrameworkEdges(edges: readonly SymbolEdgeRow[]): readonly SymbolEdgeRow[] {
  const seen = new Set<string>();
  const out: SymbolEdgeRow[] = [];
  for (const edge of edges) {
    if (edge.sourceId === edge.targetId) continue;
    const key = `${edge.sourceId}|${edge.targetId}|${edge.kind}|${edge.callLine}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(edge);
    }
  }
  return out;
}

export const cordisSynthesizer: GraphSynthesizer = {
  id: "harness:cordis-di",
  synthesize(context: SynthesizerContext): readonly SymbolEdgeRow[] {
    const nodesByFile = indexNodesByFile(context.nodes);
    const providers = new Map<string, SymbolNodeRow[]>();
    const consumers: Array<{ readonly svc: string; readonly node: SymbolNodeRow; readonly line: number }> = [];

    const addProvider = (svc: string, node: SymbolNodeRow | null): void => {
      if (!node || !svc) return;
      let list = providers.get(svc);
      if (!list) {
        list = [];
        providers.set(svc, list);
      }
      if (!list.some((n) => n.nodeId === node.nodeId)) list.push(node);
    };

    const providerPatterns = [
      /\bnew\s+Service\s*\(\s*[^,)]+\s*,\s*["'`]([A-Za-z0-9_$-]+)["'`]/g,
      /\bsuper\s*\(\s*[^,)]+\s*,\s*["'`]([A-Za-z0-9_$-]+)["'`]/g,
      /\bctx\.([A-Za-z_$][A-Za-z0-9_$]*)\.register\s*\(/g,
      /\bctx\.provide\s*\(\s*["'`]([A-Za-z0-9_$-]+)["'`]/g,
    ];

    for (const [relPath, text] of context.fileTexts) {
      const lineStarts = buildLineStarts(text);

      for (const pat of providerPatterns) {
        pat.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = pat.exec(text)) !== null) {
          const line = offsetToLine(lineStarts, m.index);
          addProvider(m[1]!, resolveNodeAtLine(nodesByFile, relPath, line));
        }
      }

      for (const call of extractBalancedCallSlices(text, /\bdefinePlugin\s*\(/g)) {
        const pluginLine = offsetToLine(lineStarts, call.startOffset);
        const pluginNode = resolveNodeAtLine(nodesByFile, relPath, pluginLine);
        if (!pluginNode) continue;

        const arrRe = /\binject\s*:\s*\[([\s\S]*?)\]/g;
        let arrMatch: RegExpExecArray | null;
        while ((arrMatch = arrRe.exec(call.body)) !== null) {
          const arrOffset = call.startOffset + arrMatch.index + arrMatch[0].indexOf("[");
          const itemRe = /["'`]([A-Za-z0-9_$-]+)["'`]/g;
          let item: RegExpExecArray | null;
          while ((item = itemRe.exec(arrMatch[1]!)) !== null) {
            const line = offsetToLine(lineStarts, arrOffset + item.index);
            consumers.push({ svc: item[1]!, node: pluginNode, line });
          }
        }
      }
    }

    const edges: SymbolEdgeRow[] = [];
    for (const consumer of consumers) {
      const svcProviders = providers.get(consumer.svc);
      if (!svcProviders) continue;
      for (const providerNode of svcProviders) {
        edges.push({
          checkoutId: context.checkoutId,
          sourceId: consumer.node.nodeId,
          targetId: providerNode.nodeId,
          kind: EdgeKind.References,
          provenance: EdgeProvenance.Framework,
          confidence: 0.85,
          callLine: consumer.line,
        });
      }
    }
    return dedupeFrameworkEdges(edges);
  },
};

function classifyEventRole(text: string, lines: readonly string[], lineNo: number, matchOffset: number): "pub" | "sub" | null {
  const pubRe = /(?:\.\s*(?:publish|emit)|\bdispatch)\s*\(/g;
  const subRe = /\b(?:subscribe|invalidation|registerHook)\b/g;

  const lastIndexIn = (s: string, re: RegExp): number => {
    re.lastIndex = 0;
    let last = -1;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) last = m.index;
    return last;
  };

  const curLine = lines[lineNo - 1] ?? "";
  const samePub = lastIndexIn(curLine, pubRe);
  const sameSub = lastIndexIn(curLine, subRe);
  if (samePub >= 0 || sameSub >= 0) {
    return samePub > sameSub ? "pub" : "sub";
  }

  const windowStart = Math.max(0, matchOffset - 220);
  let prefix = text.slice(windowStart, matchOffset);
  const semiIdx = prefix.lastIndexOf(";");
  if (semiIdx >= 0) prefix = prefix.slice(semiIdx + 1);

  const winPub = lastIndexIn(prefix, pubRe);
  const winSub = lastIndexIn(prefix, subRe);
  if (winPub < 0 && winSub < 0) return null;
  return winPub > winSub ? "pub" : "sub";
}

export const eventBusSynthesizer: GraphSynthesizer = {
  id: "harness:event-bus",
  synthesize(context: SynthesizerContext): readonly SymbolEdgeRow[] {
    const nodesByFile = indexNodesByFile(context.nodes);
    const publishers = new Map<string, Array<{ readonly node: SymbolNodeRow; readonly line: number }>>();
    const subscribers = new Map<string, SymbolNodeRow[]>();
    const eventRe = /\b(EventType|HookEvent)\.([A-Za-z_$][A-Za-z0-9_$]*)\b/g;

    for (const [relPath, text] of context.fileTexts) {
      const lineStarts = buildLineStarts(text);
      const lines = text.split(/\r?\n/);
      eventRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = eventRe.exec(text)) !== null) {
        const eventKey = `${m[1]!}.${m[2]!}`;
        const line = offsetToLine(lineStarts, m.index);
        const role = classifyEventRole(text, lines, line, m.index);
        if (!role) continue;
        const node = resolveNodeAtLine(nodesByFile, relPath, line);
        if (!node) continue;

        if (role === "pub") {
          let list = publishers.get(eventKey);
          if (!list) {
            list = [];
            publishers.set(eventKey, list);
          }
          list.push({ node, line });
        } else {
          let list = subscribers.get(eventKey);
          if (!list) {
            list = [];
            subscribers.set(eventKey, list);
          }
          if (!list.some((n) => n.nodeId === node.nodeId)) list.push(node);
        }
      }
    }

    const edges: SymbolEdgeRow[] = [];
    for (const [eventKey, pubs] of publishers) {
      const subs = subscribers.get(eventKey);
      if (!subs) continue;
      for (const pub of pubs) {
        for (const subNode of subs) {
          edges.push({
            checkoutId: context.checkoutId,
            sourceId: pub.node.nodeId,
            targetId: subNode.nodeId,
            kind: EdgeKind.References,
            provenance: EdgeProvenance.Framework,
            confidence: 0.80,
            callLine: pub.line,
          });
        }
      }
    }
    return dedupeFrameworkEdges(edges);
  },
};

function extractRoutePattern(node: SymbolNodeRow): readonly string[] | null {
  for (const candidate of [node.name, node.qualifiedName, node.signature]) {
    const match = /(\/api(?:\/[A-Za-z0-9_.:{}-]+)*)/.exec(candidate) ?? /(\/[A-Za-z0-9_.:{}-]+(?:\/[A-Za-z0-9_.:{}-]+)*)/.exec(candidate);
    if (match) {
      const clean = match[1]!.split("?")[0]!.replace(/\/+$/, "") || "/";
      return clean.split("/").filter(Boolean);
    }
  }
  return null;
}

function routeMatchesClientPath(routeSegments: readonly string[], clientRawPath: string): boolean {
  const normalized = clientRawPath
    .replace(/\$\{[^}]+\}/g, "__param__")
    .split("?")[0]!
    .replace(/\/+$/, "");
  const clientSegments = normalized.split("/").filter(Boolean);
  if (routeSegments.length !== clientSegments.length) return false;

  for (let i = 0; i < routeSegments.length; i++) {
    const rSeg = routeSegments[i]!;
    const cSeg = clientSegments[i]!;
    const isParam = rSeg.startsWith(":") || (rSeg.startsWith("{") && rSeg.endsWith("}")) || rSeg === "*";
    if (!isParam && cSeg !== "__param__" && rSeg !== cSeg) {
      return false;
    }
  }
  return true;
}

export const httpRouteSynthesizer: GraphSynthesizer = {
  id: "harness:http-routes",
  synthesize(context: SynthesizerContext): readonly SymbolEdgeRow[] {
    const routeEntries: Array<{ readonly node: SymbolNodeRow; readonly segments: readonly string[] }> = [];
    for (const node of context.nodes) {
      if (node.kind !== SymbolKind.Route) continue;
      const segments = extractRoutePattern(node);
      if (segments && segments.length > 0) routeEntries.push({ node, segments });
    }
    if (routeEntries.length === 0) return [];

    const nodesByFile = indexNodesByFile(context.nodes);
    const fetchRe = /\bfetch\s*\(\s*(["'`])((?:https?:\/\/[^/"'`]+)?\/api\/[^"'`]*)\1/g;
    const edges: SymbolEdgeRow[] = [];

    for (const [relPath, text] of context.fileTexts) {
      const lineStarts = buildLineStarts(text);
      fetchRe.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = fetchRe.exec(text)) !== null) {
        const rawUrl = m[2]!.replace(/^https?:\/\/[^/]+/, "");
        const line = offsetToLine(lineStarts, m.index);
        const callerNode = resolveNodeAtLine(nodesByFile, relPath, line);
        if (!callerNode) continue;

        for (const route of routeEntries) {
          if (routeMatchesClientPath(route.segments, rawUrl)) {
            edges.push({
              checkoutId: context.checkoutId,
              sourceId: callerNode.nodeId,
              targetId: route.node.nodeId,
              kind: EdgeKind.RoutesTo,
              provenance: EdgeProvenance.Framework,
              confidence: 0.82,
              callLine: line,
            });
          }
        }
      }
    }
    return dedupeFrameworkEdges(edges);
  },
};

export const HARNESS_SYNTHESIZERS: readonly GraphSynthesizer[] = [
  cordisSynthesizer,
  eventBusSynthesizer,
  httpRouteSynthesizer,
];
