import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { EdgeKind, EdgeProvenance, ParseStatus, SymbolKind } from "../../packages/plugin-code-graph/src/Names";
import { CodeGraphService } from "../../packages/plugin-code-graph/src/CodeGraphService";
import { gitCheckoutIdentity, SqliteGraphStore } from "../../packages/plugin-code-graph/src/store/SqliteGraphStore";
import type { ExtractedFile, ExtractedImport, ExtractedRef, ExtractedSymbol } from "../../packages/plugin-code-graph/src/Types";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Deterministic mini-extractor for store & resolver integration tests.
 * Extracts exported functions, imports, barrel re-exports, and function calls,
 * computing `surfaceSha` strictly from exported signatures + imports so body-local edits preserve `surfaceSha`.
 */
function testExtract(relPath: string, content: string): ExtractedFile {
  if (!relPath.endsWith(".ts")) {
    return {
      language: "unknown",
      parseStatus: ParseStatus.Unsupported,
      lineCount: content.split(/\r?\n/).length,
      surfaceSha: "",
      refBloomHex: "",
      symbols: [],
      imports: [],
      refs: [],
    };
  }

  const lines = content.split(/\r?\n/);
  const symbols: ExtractedSymbol[] = [];
  const imports: ExtractedImport[] = [];
  const refs: ExtractedRef[] = [];

  let currentFnLocalId: string | null = null;

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();

    // `export * from "./foo"`
    const wildcardReExport = /^export\s+\*\s+from\s+["']([^"']+)["']/.exec(trimmed);
    if (wildcardReExport !== null) {
      imports.push({
        specifier: wildcardReExport[1]!,
        importedName: "*",
        localAlias: "*",
        isReExport: true,
        isDynamic: false,
        line: lineNo,
      });
      return;
    }

    // `export { a, b as c } from "./foo"`
    const namedReExport = /^export\s+\{([^}]+)\}\s+from\s+["']([^"']+)["']/.exec(trimmed);
    if (namedReExport !== null) {
      const spec = namedReExport[2]!;
      for (const part of namedReExport[1]!.split(",")) {
        const tok = part.trim();
        if (!tok) continue;
        const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(tok);
        imports.push({
          specifier: spec,
          importedName: asMatch ? asMatch[1]! : tok,
          localAlias: asMatch ? asMatch[2]! : tok,
          isReExport: true,
          isDynamic: false,
          line: lineNo,
        });
      }
      return;
    }

    // `import { a, b as c } from "./foo"`
    const namedImport = /^import\s+\{([^}]+)\}\s+from\s+["']([^"']+)["']/.exec(trimmed);
    if (namedImport !== null) {
      const spec = namedImport[2]!;
      for (const part of namedImport[1]!.split(",")) {
        const tok = part.trim();
        if (!tok) continue;
        const asMatch = /^(\w+)\s+as\s+(\w+)$/.exec(tok);
        imports.push({
          specifier: spec,
          importedName: asMatch ? asMatch[1]! : tok,
          localAlias: asMatch ? asMatch[2]! : tok,
          isReExport: false,
          isDynamic: false,
          line: lineNo,
        });
      }
      return;
    }

    // `[export] function fooBar(...)`
    const fnMatch = /^(export\s+)?function\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/.exec(trimmed);
    if (fnMatch !== null) {
      const isExported = Boolean(fnMatch[1]);
      const fnName = fnMatch[2]!;
      const params = fnMatch[3]!;
      const localId = `fn:${fnName}`;
      currentFnLocalId = localId;
      symbols.push({
        localId,
        kind: SymbolKind.Function,
        name: fnName,
        qualifiedName: `${relPath}#${fnName}`,
        startLine: lineNo,
        endLine: lineNo + 2,
        signature: `function ${fnName}(${params})`,
        docstring: `Handles ${fnName}`,
        returnType: null,
        parentLocalId: null,
        isExported,
      });
      return;
    }

    if (trimmed === "}") {
      currentFnLocalId = null;
      return;
    }

    // Simple call expression inside function body: `targetFn(...)`
    const callRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = callRe.exec(trimmed)) !== null) {
      const callee = m[1]!;
      if (callee === "if" || callee === "for" || callee === "while" || callee === "return") {
        continue;
      }
      refs.push({
        fromLocalId: currentFnLocalId,
        refName: callee,
        receiverHint: null,
        kind: EdgeKind.Calls,
        line: lineNo,
      });
    }
  });

  const surfacePayload = JSON.stringify({
    exports: symbols
      .filter((s) => s.isExported)
      .map((s) => ({ kind: s.kind, name: s.name, sig: s.signature })),
    imports: imports.map((i) => ({
      spec: i.specifier,
      imp: i.importedName,
      alias: i.localAlias,
      re: i.isReExport,
    })),
  });

  return {
    language: "typescript",
    parseStatus: ParseStatus.Ok,
    lineCount: lines.length,
    surfaceSha: sha256(surfacePayload).slice(0, 16),
    refBloomHex: "00".repeat(8),
    symbols,
    imports,
    refs,
  };
}

function writeRepoFiles(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

describe("SqliteGraphStore + Resolver", () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("(a) cold index + cross-file import & barrel re-export + FTS5 punctuation-safe search + name_segments", async () => {
    const work = makeTempDir("cg-store-cold-");
    const repoDir = join(work, "repo");
    const dbPath = join(work, "db", "graph.sqlite");

    writeRepoFiles(repoDir, {
      "src/core/calcTaxAmount.ts": [
        "export function calculateInvoiceTax(subtotal: number) {",
        "  return subtotal * 2;",
        "}",
      ].join("\n"),
      "src/core/index.ts": `export { calculateInvoiceTax } from "./calcTaxAmount";\n`,
      "src/index.ts": `export * from "./core";\n`,
      "src/app/checkoutHandler.ts": [
        `import { calculateInvoiceTax } from "../index";`,
        "export function runCheckoutFlow(total: number) {",
        "  const tax = calculateInvoiceTax(total);",
        "  const missing = unknownDynamicHelper(tax);",
        "  return missing;",
        "}",
      ].join("\n"),
    });

    const store = new SqliteGraphStore(dbPath);
    try {
      const res = await store.indexCheckout({
        rootPath: repoDir,
        checkoutId: "co-main",
        extractorVersion: "v1",
        extract: testExtract,
      });

      expect(res.snapshot.checkoutId).toBe("co-main");
      expect(res.snapshot.fileCount).toBe(4);
      expect(res.parsedFiles).toBe(4);
      expect(res.earlyCutoff).toBe(false);

      // Verify exact symbol lookup
      const taxNodes = store.findNodesByExactName("co-main", "calculateInvoiceTax");
      expect(taxNodes.length).toBe(1);
      const taxNode = taxNodes[0]!;
      expect(taxNode.relPath).toBe("src/core/calcTaxAmount.ts");

      const handlerNodes = store.findNodesByExactName("co-main", "runCheckoutFlow");
      expect(handlerNodes.length).toBe(1);
      const handlerNode = handlerNodes[0]!;

      // Verify 2-hop barrel re-export resolved `runCheckoutFlow` -> `calculateInvoiceTax` call edge
      const incomingToTax = store.getEdgesForNodes("co-main", [taxNode.nodeId], "incoming");
      const callEdge = incomingToTax.find(
        (e) => e.sourceId === handlerNode.nodeId && e.kind === EdgeKind.Calls,
      );
      expect(callEdge).toBeDefined();
      expect(callEdge?.provenance).toBe(EdgeProvenance.Ast);
      expect(callEdge?.confidence).toBe(0.9);

      // Verify unresolved ref fail-closed into unresolved_refs
      const unresolved = store.getUnresolvedRefs("co-main", {
        fromNodeIds: [handlerNode.nodeId],
      });
      expect(unresolved.map((u) => u.refName)).toContain("unknownDynamicHelper");

      // Verify FTS5 search handles hostile punctuation / FTS operators without throwing
      const ftsHits = store.searchFts(
        "co-main",
        [`calculateInvoiceTax:("NEAR"* OR -AND) [checkout]?`],
        10,
      );
      expect(ftsHits.length).toBeGreaterThan(0);
      expect(ftsHits[0]!.node.name).toBe("calculateInvoiceTax");
      expect(ftsHits[0]!.bm25Score).toBeGreaterThan(0);

      // Verify name_segments camelCase decomposition (`calculate`, `invoice`, `tax`)
      const expanded = store.expandNameSegments("co-main", ["invoice", "tax"], 10);
      expect(expanded[0]).toBe("calculateinvoicetax");
    } finally {
      store.close();
    }
  });

  test("(b) holdsSecrets excludes .env & secrets.json from checkout_files and symbol_nodes", async () => {
    const work = makeTempDir("cg-store-secrets-");
    const repoDir = join(work, "repo");
    const dbPath = join(work, "graph.sqlite");

    writeRepoFiles(repoDir, {
      "src/safeService.ts": [
        "export function safePublicApi() {",
        "  return 42;",
        "}",
      ].join("\n"),
      ".env": "OPENAI_API_KEY=sk-live-super-secret\n",
      ".env.production": "DATABASE_URL=postgres://secret\n",
      "secrets.json": `{"apiKey": "top-secret"}\n`,
      "config/secrets.json": `{"nestedSecret": "top-secret"}\n`,
    });

    const extractedPaths: string[] = [];
    const store = new SqliteGraphStore(dbPath);
    try {
      const res = await store.indexCheckout({
        rootPath: repoDir,
        checkoutId: "co-sec",
        extractorVersion: "v1",
        extract: (relPath, content) => {
          extractedPaths.push(relPath);
          return testExtract(relPath, content);
        },
      });

      expect(res.snapshot.fileCount).toBe(1);
      expect(extractedPaths).toEqual(["src/safeService.ts"]);

      const indexedFiles = store.listCheckoutFiles("co-sec").map((f) => f.relPath);
      expect(indexedFiles).toEqual(["src/safeService.ts"]);
      expect(store.getCheckoutFile("co-sec", ".env")).toBeNull();
      expect(store.getCheckoutFile("co-sec", "secrets.json")).toBeNull();
      expect(store.getCheckoutFile("co-sec", "config/secrets.json")).toBeNull();
    } finally {
      store.close();
    }
  });

  test("(c) worktree file_blobs cache sharing across 2 checkouts avoids re-extracting unchanged files", async () => {
    const work = makeTempDir("cg-store-wt-");
    const wt1 = join(work, "wt1");
    const wt2 = join(work, "wt2");
    const sharedDbPath = join(work, "family.sqlite");

    const sharedFiles: Record<string, string> = {
      "src/alpha.ts": "export function alphaShared() {\n  return 1;\n}\n",
      "src/beta.ts": [
        `import { alphaShared } from "./alpha";`,
        "export function betaShared() {",
        "  return alphaShared();",
        "}",
      ].join("\n"),
    };

    writeRepoFiles(wt1, sharedFiles);
    writeRepoFiles(wt2, {
      ...sharedFiles,
      "src/gammaOnlyInWt2.ts": [
        `import { betaShared } from "./beta";`,
        "export function gammaFeature() {",
        "  return betaShared();",
        "}",
      ].join("\n"),
    });

    const store = new SqliteGraphStore(sharedDbPath);
    try {
      let wt1Extracts = 0;
      const res1 = await store.indexCheckout({
        rootPath: wt1,
        checkoutId: "wt-1",
        extractorVersion: "v1",
        extract: (relPath, content) => {
          wt1Extracts += 1;
          return testExtract(relPath, content);
        },
      });
      expect(res1.parsedFiles).toBe(2);
      expect(wt1Extracts).toBe(2);

      const wt2ExtractedPaths: string[] = [];
      const res2 = await store.indexCheckout({
        rootPath: wt2,
        checkoutId: "wt-2",
        extractorVersion: "v1",
        extract: (relPath, content) => {
          wt2ExtractedPaths.push(relPath);
          return testExtract(relPath, content);
        },
      });

      // Unchanged alpha.ts & beta.ts hit `file_blobs` from wt-1; only gammaOnlyInWt2.ts is parsed!
      expect(res2.cacheHits).toBe(2);
      expect(res2.parsedFiles).toBe(1);
      expect(wt2ExtractedPaths).toEqual(["src/gammaOnlyInWt2.ts"]);

      // Both checkouts coexist independently in the family store
      expect(store.getSnapshot("wt-1")?.fileCount).toBe(2);
      expect(store.getSnapshot("wt-2")?.fileCount).toBe(3);
      expect(store.findNodesByExactName("wt-2", "gammaFeature").length).toBe(1);
      expect(store.findNodesByExactName("wt-1", "gammaFeature").length).toBe(0);
    } finally {
      store.close();
    }
  });

  test("(d) body-local edit preserves surfaceSha and reports earlyCutoff: true", async () => {
    const work = makeTempDir("cg-store-cutoff-");
    const repoDir = join(work, "repo");
    const dbPath = join(work, "graph.sqlite");

    const targetRel = "src/worker.ts";
    writeRepoFiles(repoDir, {
      "src/helper.ts": "export function formatLabel(x: number) {\n  return x;\n}\n",
      [targetRel]: [
        `import { formatLabel } from "./helper";`,
        "export function computeReport(input: number) {",
        "  return formatLabel(input + 1);",
        "}",
      ].join("\n"),
    });

    const store = new SqliteGraphStore(dbPath);
    try {
      const initial = await store.indexCheckout({
        rootPath: repoDir,
        checkoutId: "co-cutoff",
        extractorVersion: "v1",
        extract: testExtract,
      });
      expect(initial.earlyCutoff).toBe(false);

      // Edit ONLY the body of `computeReport` (signature & imports unchanged -> same surfaceSha)
      const absTarget = join(repoDir, targetRel);
      writeFileSync(
        absTarget,
        [
          `import { formatLabel } from "./helper";`,
          "export function computeReport(input: number) {",
          "  const adjusted = input + 9999;",
          "  return formatLabel(adjusted);",
          "}",
        ].join("\n"),
        "utf8",
      );
      const future = new Date(Date.now() + 5_000);
      utimesSync(absTarget, future, future);

      const bodyEditRes = await store.indexCheckout({
        rootPath: repoDir,
        checkoutId: "co-cutoff",
        extractorVersion: "v1",
        extract: testExtract,
      });
      expect(bodyEditRes.parsedFiles).toBe(1);
      expect(bodyEditRes.cacheHits).toBe(1);
      expect(bodyEditRes.earlyCutoff).toBe(true);

      // Now change the exported signature -> surfaceSha changes -> earlyCutoff must be false
      writeFileSync(
        absTarget,
        [
          `import { formatLabel } from "./helper";`,
          "export function computeReport(input: number, verbose: boolean) {",
          "  return formatLabel(input);",
          "}",
        ].join("\n"),
        "utf8",
      );
      const future2 = new Date(Date.now() + 10_000);
      utimesSync(absTarget, future2, future2);

      const sigEditRes = await store.indexCheckout({
        rootPath: repoDir,
        checkoutId: "co-cutoff",
        extractorVersion: "v1",
        extract: testExtract,
      });
      expect(sigEditRes.earlyCutoff).toBe(false);
    } finally {
      store.close();
    }
  });

  test("(e) corrupt SQLite DB auto-recovers cleanly on open", async () => {
    const work = makeTempDir("cg-store-corrupt-");
    const repoDir = join(work, "repo");
    const dbPath = join(work, "corrupt.sqlite");

    writeRepoFiles(repoDir, {
      "src/recoverMe.ts": "export function survivedCorruption() {\n  return true;\n}\n",
    });

    // Write garbage bytes to simulate corrupt SQLite database + stale WAL/SHM files
    writeFileSync(dbPath, Buffer.from("NOT_A_VALID_SQLITE_3_HEADER_CORRUPT_PAYLOAD_1234567890"));
    writeFileSync(`${dbPath}-wal`, Buffer.from("GARBAGE_WAL_DATA"));
    writeFileSync(`${dbPath}-shm`, Buffer.from("GARBAGE_SHM_DATA"));

    const store = new SqliteGraphStore(dbPath);
    try {
      const res = await store.indexCheckout({
        rootPath: repoDir,
        checkoutId: "co-recovered",
        extractorVersion: "v1",
        extract: testExtract,
      });
      expect(res.snapshot.fileCount).toBe(1);
      const found = store.findNodesByExactName("co-recovered", "survivedCorruption");
      expect(found.length).toBe(1);
    } finally {
      store.close();
    }
  });
});

async function git(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, stdout: "pipe", stderr: "ignore" });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out.trim();
}

describe("code graph indexing stays off the main loop", () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  test("gitCheckoutIdentity reads the head and the common git dir of a repository", async () => {
    const repo = makeTempDir("cg-id-git-");
    writeRepoFiles(repo, { "a.ts": "export const a = 1;\n" });
    await git(repo, "init", "-q");
    await git(repo, "add", ".");
    await git(repo, "commit", "-q", "-m", "init");
    const head = await git(repo, "rev-parse", "HEAD");

    const id = await gitCheckoutIdentity(repo);

    expect(id.headSha).toBe(head);
    expect(id.commonGitDir?.endsWith("/.git")).toBe(true);
  });

  test("gitCheckoutIdentity falls back to a path hash for a folder that is not a git repository", async () => {
    const dir = makeTempDir("cg-id-plain-");

    const id = await gitCheckoutIdentity(dir);

    expect(id.headSha).toBeNull();
    expect(id.commonGitDir).toBeNull();
    expect(id.checkoutId).toBe(id.familyId);
    expect(id.checkoutId).toMatch(/^[0-9a-f]{16}$/);
  });

  test("indexing a few hundred files leaves the event loop free (max tick gap under 50 ms)", async () => {
    const work = makeTempDir("cg-yield-");
    const repoDir = join(work, "repo");
    const files: Record<string, string> = {};
    for (let i = 0; i < 600; i++) {
      const body = Array.from({ length: 40 }, (_, n) => `export function fn_${i}_${n}(x: number) {\n  return fn_${i}_${(n + 1) % 40}(x + ${n});\n}`).join("\n");
      files[`src/d${i % 20}/f${i}.ts`] = body;
    }
    writeRepoFiles(repoDir, files);

    const store = new SqliteGraphStore(join(work, "db", "graph.sqlite"));
    let maxGap = 0;
    let last = performance.now();
    const ticker = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
    }, 1);
    try {
      const res = await store.indexCheckout({ rootPath: repoDir, checkoutId: "co-big", extractorVersion: "v1", extract: testExtract });
      expect(res.snapshot.fileCount).toBe(600);
    } finally {
      clearInterval(ticker);
      store.close();
    }

    expect(maxGap).toBeLessThan(50);
  }, 60_000);

  test.each([
    { callers: 2, builds: 1 },
    { callers: 5, builds: 1 },
  ])("$callers concurrent callers for one root share $builds build", async ({ callers, builds }) => {
    const work = makeTempDir("cg-inflight-");
    const repoDir = join(work, "repo");
    writeRepoFiles(repoDir, { "src/a.ts": "export function a() {\n  return 1;\n}\n" });
    const service = new CodeGraphService(join(work, "data"));
    try {
      const results = await Promise.all(Array.from({ length: callers }, () => service.ensureIndexed(repoDir)));

      expect(new Set(results.map((r) => r.snapshot.builtAt)).size).toBe(builds);
      expect(new Set(results.map((r) => r.snapshot)).size).toBe(builds);
    } finally {
      service.dispose();
    }
  });
});
