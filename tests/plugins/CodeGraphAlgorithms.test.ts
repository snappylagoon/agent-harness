import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EdgeKind, EdgeProvenance, SymbolKind } from "../../packages/plugin-code-graph/src/Names";
import type {
  CheckoutFileRow,
  SymbolEdgeRow,
  SymbolNodeRow,
} from "../../packages/plugin-code-graph/src/Types";
import {
  coNamedInFile,
  type IGraphQueryReader,
  parseExploreQuery,
  rankSubgraphWithRwr,
} from "../../packages/plugin-code-graph/src/graph/Rwr";
import {
  computeBlastRadius,
  runRgResidualCheck,
  traceCallSpine,
} from "../../packages/plugin-code-graph/src/graph/FlowAndImpact";
import { HARNESS_SYNTHESIZERS } from "../../packages/plugin-code-graph/src/synthesizers/HarnessSynthesizers";

const CHECKOUT = "chk-test";

function makeNode(
  nodeId: string,
  name: string,
  relPath: string,
  kind: SymbolKind = SymbolKind.Function,
  startLine = 1,
  endLine = 20,
): SymbolNodeRow {
  return {
    checkoutId: CHECKOUT,
    nodeId,
    kind,
    name,
    nameLower: name.toLowerCase(),
    qualifiedName: name,
    relPath,
    language: "typescript",
    startLine,
    endLine,
    signature: `${name}()`,
    docstring: null,
    returnType: null,
    isExported: true,
  };
}

function makeEdge(
  sourceId: string,
  targetId: string,
  kind: EdgeKind = EdgeKind.Calls,
  provenance: EdgeProvenance = EdgeProvenance.Ast,
  callLine = 5,
  confidence = 0.95,
): SymbolEdgeRow {
  return {
    checkoutId: CHECKOUT,
    sourceId,
    targetId,
    kind,
    provenance,
    confidence,
    callLine,
  };
}

function createMemoryReader(
  nodes: readonly SymbolNodeRow[],
  edges: readonly SymbolEdgeRow[],
  files?: readonly CheckoutFileRow[],
): IGraphQueryReader {
  const checkoutFiles: CheckoutFileRow[] =
    files ? [...files] : [...new Set(nodes.map((n) => n.relPath))].map((relPath) => ({
      checkoutId: CHECKOUT,
      relPath,
      contentSha256: "sha",
      sizeBytes: 512,
      mtimeMs: 1,
      language: "typescript",
      isGenerated: false,
      isTest: relPath.includes(".test."),
    }));

  return {
    findNodesByExactName: (_cid, name) => nodes.filter((n) => n.nameLower === name.toLowerCase()),
    getNodesInFile: (_cid, relPath) => nodes.filter((n) => n.relPath === relPath),
    getNodesByIds: (_cid, ids) => {
      const set = new Set(ids);
      return nodes.filter((n) => set.has(n.nodeId));
    },
    getEdgesForNodes: (_cid, ids, dir) => {
      const set = new Set(ids);
      return edges.filter((e) =>
        dir === "outgoing"
          ? set.has(e.sourceId)
          : dir === "incoming"
            ? set.has(e.targetId)
            : set.has(e.sourceId) || set.has(e.targetId),
      );
    },
    searchFts: (_cid, tokens) => {
      const low = tokens.map((t) => t.toLowerCase());
      return nodes
        .filter((n) => low.some((t) => n.nameLower.includes(t)))
        .map((node) => ({ node, bm25Score: -2.0 }));
    },
    expandNameSegments: (_cid, segs) => {
      const low = segs.map((s) => s.toLowerCase());
      return [...new Set(nodes.filter((n) => low.some((s) => n.nameLower.includes(s))).map((n) => n.name))];
    },
    listCheckoutFiles: () => checkoutFiles,
  };
}

describe("CodeGraphAlgorithms", () => {
  test("parseExploreQuery and coNamedInFile guard generic bare words", () => {
    const parsed = parseExploreQuery("how does auth check tokens in src/auth/jwt.ts:10-25 Foo::bar");
    expect(parsed.pinnedFiles).toEqual([{ relPath: "src/auth/jwt.ts", startLine: 10, endLine: 25 }]);
    expect(parsed.qualifiedSymbols).toContain("Foo::bar");
    expect(parsed.bareWords).toEqual(["auth", "check", "tokens"]);

    const unrelatedNodes = [makeNode("u1", "check", "src/health/ping.ts")];
    const relatedNodes = [
      makeNode("a1", "check", "src/auth/verify.ts"),
      makeNode("a2", "decodeToken", "src/auth/verify.ts"),
    ];
    expect(coNamedInFile("check", "src/health/ping.ts", unrelatedNodes, parsed.bareWords)).toBe(false);
    expect(coNamedInFile("check", "src/auth/verify.ts", relatedNodes, parsed.bareWords)).toBe(true);
  });

  test("rankSubgraphWithRwr ranks connected cluster above isolated hit and marks >=3 sibling implementors skeletonOnly", () => {
    const nodes: SymbolNodeRow[] = [
      makeNode("c1", "verifyToken", "src/auth/core.ts"),
      makeNode("c2", "loadSigningKey", "src/auth/keys.ts"),
      makeNode("iso", "verifyToken", "src/legacy/orphan.ts"),
      makeNode("iface", "TokenStore", "src/auth/store.ts", SymbolKind.Interface),
      makeNode("impl1", "RedisTokenStore", "src/auth/stores/redis.ts", SymbolKind.Class),
      makeNode("impl2", "MemoryTokenStore", "src/auth/stores/memory.ts", SymbolKind.Class),
      makeNode("impl3", "SqlTokenStore", "src/auth/stores/sql.ts", SymbolKind.Class),
    ];
    const edges: SymbolEdgeRow[] = [
      makeEdge("c1", "c2", EdgeKind.Calls),
      makeEdge("c1", "iface", EdgeKind.Calls),
      makeEdge("c2", "impl1", EdgeKind.References),
      makeEdge("impl1", "iface", EdgeKind.Implements),
      makeEdge("impl2", "iface", EdgeKind.Implements),
      makeEdge("impl3", "iface", EdgeKind.Implements),
    ];

    const res = rankSubgraphWithRwr({
      checkoutId: CHECKOUT,
      query: "verifyToken",
      reader: createMemoryReader(nodes, edges),
    });

    const coreRank = res.rankedFiles.findIndex((f) => f.relPath === "src/auth/core.ts");
    const orphanRank = res.rankedFiles.findIndex((f) => f.relPath === "src/legacy/orphan.ts");
    expect(coreRank).toBeGreaterThanOrEqual(0);
    expect(coreRank).toBeLessThan(orphanRank);

    const implFiles = res.rankedFiles.filter((f) => f.relPath.startsWith("src/auth/stores/"));
    expect(implFiles).toHaveLength(3);
    expect(implFiles[0]!.skeletonOnly).toBe(false);
    expect(implFiles[1]!.skeletonOnly).toBe(true);
    expect(implFiles[2]!.skeletonOnly).toBe(true);
  });

  test("traceCallSpine finds bidirectional path and computeBlastRadius buckets callers and filters depth-2 heuristics", () => {
    const nodes: SymbolNodeRow[] = [
      makeNode("target", "saveUser", "src/db/user.ts"),
      makeNode("mid", "createAccount", "src/svc/account.ts"),
      makeNode("topProd", "signupHandler", "src/api/signup.ts"),
      makeNode("heurHop2", "noisyCaller", "src/misc/noise.ts"),
      makeNode("tDirect", "testSaveUser", "tests/user.test.ts"),
      makeNode("tIndirect", "testSignupFlow", "tests/signup.test.ts"),
    ];
    const edges: SymbolEdgeRow[] = [
      makeEdge("mid", "target", EdgeKind.Calls, EdgeProvenance.Ast, 12),
      makeEdge("topProd", "mid", EdgeKind.Calls, EdgeProvenance.Ast, 30),
      makeEdge("heurHop2", "mid", EdgeKind.Calls, EdgeProvenance.Heuristic, 44, 0.5),
      makeEdge("tDirect", "target", EdgeKind.Calls, EdgeProvenance.Ast, 8),
      makeEdge("tIndirect", "mid", EdgeKind.Calls, EdgeProvenance.Ast, 19),
    ];
    const reader = createMemoryReader(nodes, edges);

    const spine = traceCallSpine({
      checkoutId: CHECKOUT,
      endpointNodeIds: ["topProd", "target"],
      reader,
    });
    expect(spine.hops).toHaveLength(2);
    expect(spine.spineNodeIds.has("mid")).toBe(true);

    const blast = computeBlastRadius({
      checkoutId: CHECKOUT,
      targetNodeIds: ["target"],
      reader,
      depth: 2,
    });
    expect(blast.production.map((e) => e.node.nodeId)).toEqual(["mid", "topProd"]);
    expect(blast.directTests.map((e) => e.node.nodeId)).toEqual(["tDirect"]);
    expect(blast.indirectTests.map((e) => e.node.nodeId)).toEqual(["tIndirect"]);
  });

  test("runRgResidualCheck subtracts known call sites and excludes secret files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-rg-test-"));
    try {
      writeFileSync(join(dir, "known.ts"), "export const x = computeMagicToken();\n");
      writeFileSync(join(dir, "dynamic.ts"), "// line 1\nconst fn = registry['computeMagicToken'];\n");
      writeFileSync(join(dir, ".env"), "SECRET_HOOK=computeMagicToken\n");

      const hits = await runRgResidualCheck({
        rootPath: dir,
        symbolName: "computeMagicToken",
        knownFilesAndLines: new Set(["known.ts:1"]),
      });
      expect(hits).toEqual([
        { relPath: "dynamic.ts", line: 2, snippet: "const fn = registry['computeMagicToken'];" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("runRgResidualCheck falls back to a file scan with the same hits when rg is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-rg-fallback-"));
    try {
      writeFileSync(join(dir, "known.ts"), "export const x = computeMagicToken();\n");
      writeFileSync(join(dir, "dynamic.ts"), "// line 1\nconst fn = registry['computeMagicToken'];\n");
      writeFileSync(join(dir, ".env"), "SECRET_HOOK=computeMagicToken\n");

      const hits = await runRgResidualCheck({
        rootPath: dir,
        symbolName: "computeMagicToken",
        knownFilesAndLines: new Set(["known.ts:1"]),
        rgCommand: "rg-does-not-exist-xyz",
      });
      expect(hits).toEqual([
        { relPath: "dynamic.ts", line: 2, snippet: "const fn = registry['computeMagicToken'];" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("runRgResidualCheck fallback scan does not block the event loop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-rg-loop-"));
    try {
      const body = "const filler = 1;\n".repeat(2_000);
      for (let i = 0; i < 100; i++) writeFileSync(join(dir, `f${i}.ts`), body);
      // Warm-up: the first call pays one-time start-up costs that are not the scan.
      await runRgResidualCheck({ rootPath: dir, symbolName: "neverPresentSymbol", knownFilesAndLines: new Set(), rgCommand: null, maxHits: 1 });
      let last = performance.now();
      let maxGap = 0;
      const ticker = setInterval(() => {
        const now = performance.now();
        maxGap = Math.max(maxGap, now - last);
        last = now;
      }, 5);
      try {
        const hits = await runRgResidualCheck({
          rootPath: dir,
          symbolName: "neverPresentSymbol",
          knownFilesAndLines: new Set(),
          rgCommand: null,
        });
        expect(hits).toEqual([]);
      } finally {
        clearInterval(ticker);
      }
      expect(maxGap).toBeLessThan(50);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("HARNESS_SYNTHESIZERS emit framework edges for cordis DI, event bus, and HTTP routes", () => {
    const nodes: SymbolNodeRow[] = [
      makeNode("svcProv", "VaultService", "src/vault.ts", SymbolKind.Class, 1, 12),
      makeNode("plugCons", "chatPlugin", "src/plugin.ts", SymbolKind.Constant, 1, 15),
      makeNode("pubFn", "emitTurnDone", "src/pub.ts", SymbolKind.Function, 1, 10),
      makeNode("subFn", "onTurnDone", "src/sub.ts", SymbolKind.Function, 1, 10),
      makeNode("routeNode", "GET /api/sessions/:id", "src/routes.ts", SymbolKind.Route, 1, 10),
      makeNode("clientFn", "loadSession", "src/client.ts", SymbolKind.Function, 1, 10),
    ];
    const fileTexts = new Map<string, string>([
      ["src/vault.ts", 'class VaultService extends Service {\n  constructor(ctx) { super(ctx, "vault"); }\n}\n'],
      ["src/plugin.ts", 'export const chatPlugin = definePlugin({\n  inject: ["vault"],\n  apply() {}\n});\n'],
      ["src/pub.ts", "function emitTurnDone(bus) {\n  bus.publish(EventType.TurnCompleted, {});\n}\n"],
      ["src/sub.ts", "function onTurnDone(bus) {\n  bus.subscribe(EventType.TurnCompleted, () => {});\n}\n"],
      ["src/client.ts", "async function loadSession(id: string) {\n  return fetch(`/api/sessions/${id}`);\n}\n"],
    ]);

    const synthEdges = HARNESS_SYNTHESIZERS.flatMap((s) =>
      s.synthesize({ checkoutId: CHECKOUT, nodes, edges: [], unresolvedRefs: [], fileTexts }),
    );

    expect(synthEdges.every((e) => e.provenance === EdgeProvenance.Framework)).toBe(true);
    expect(synthEdges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: "plugCons", targetId: "svcProv", kind: EdgeKind.References }),
        expect.objectContaining({ sourceId: "pubFn", targetId: "subFn", kind: EdgeKind.References }),
        expect.objectContaining({ sourceId: "clientFn", targetId: "routeNode", kind: EdgeKind.RoutesTo }),
      ]),
    );
  });
});
