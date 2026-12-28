import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";

import { holdsSecrets, SEARCH_SKIPPED } from "@agent-harness/plugin-sdk";

import {
  DEFAULT_MAX_FILE_BYTES,
  EdgeKind,
  EdgeProvenance,
  MissedReason,
  ParseStatus,
  SymbolKind,
} from "../Names";
import type {
  CheckoutFileRow,
  ExtractedFile,
  GraphSynthesizer,
  IndexSnapshot,
  MissedFileRow,
  SymbolEdgeRow,
  SymbolNodeRow,
  UnresolvedRefRow,
} from "../Types";
import {
  discoverWorkspacePackages,
  resolveCheckoutGraph,
  splitNameSegments,
} from "./Resolver";
import { applyCodeGraphPragmas, ensureCodeGraphSchema } from "./Schema";

export interface GitCheckoutIdentity {
  readonly checkoutId: string;
  readonly familyId: string;
  readonly commonGitDir: string | null;
  readonly headSha: string | null;
}

export interface SqliteGraphStoreOptions {
  readonly readonly?: boolean;
}

export interface IndexCheckoutOptions {
  readonly rootPath: string;
  readonly checkoutId?: string;
  readonly extractorVersion: string;
  readonly extract: (relPath: string, content: string) => ExtractedFile;
  readonly synthesizers?: readonly GraphSynthesizer[];
  readonly maxFileBytes?: number;
}

export interface IndexCheckoutResult {
  readonly snapshot: IndexSnapshot;
  readonly cacheHits: number;
  readonly parsedFiles: number;
  readonly earlyCutoff: boolean;
}

const EXTRA_SKIPPED_DIRS: ReadonlySet<string> = new Set([
  ".code-graph",
  ".gitnexus",
  "work",
  "data",
  "references",
  ".tmp",
  "dist",
  "target",
]);

const BINARY_SNIFF_BYTES = 4096;
const SQLITE_BATCH_CHUNK = 400;

function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

function resolveRealSafe(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function normalizeIdentityKey(rawPath: string): string {
  const real = resolveRealSafe(rawPath).replaceAll("\\", "/").replace(/\/+$/, "");
  return process.platform === "win32" ? real.toLowerCase() : real;
}

const GIT_IDENTITY_TIMEOUT_MS = 5000;

/** Longest stretch of synchronous indexing work before the indexer yields to the event loop. */
const INDEX_SLICE_MS = 20;

const yieldToLoop = (): Promise<void> => new Promise<void>((done) => setImmediate(done));

/** Yields to the event loop when the current slice has run for INDEX_SLICE_MS. */
function newSliceYielder(): () => Promise<void> {
  let sliceStart = performance.now();
  return async () => {
    if (performance.now() - sliceStart < INDEX_SLICE_MS) return;
    await yieldToLoop();
    sliceStart = performance.now();
  };
}

/** Runs git rev-parse without blocking the loop. Resolves stdout on exit 0; null on error, timeout (child killed) or non-zero exit. */
function runGitRevParse(cwd: string): Promise<string | null> {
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
    }, GIT_IDENTITY_TIMEOUT_MS);
    try {
      child = spawn("git", ["rev-parse", "--show-toplevel", "--git-common-dir", "HEAD"], {
        cwd,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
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

export async function gitCheckoutIdentity(rootPath: string): Promise<GitCheckoutIdentity> {
  const realRoot = resolveRealSafe(rootPath);
  const fallbackHash = sha256Hex(normalizeIdentityKey(realRoot)).slice(0, 16);

  try {
    const stdout = await runGitRevParse(realRoot);

    if (stdout !== null) {
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l !== "");
      if (lines.length >= 2) {
        const topLevelRaw = lines[0]!;
        const commonDirRaw = lines[1]!;
        const headRaw = lines[2] ?? null;

        const resolvedTop = resolveRealSafe(
          isAbsolute(topLevelRaw) ? topLevelRaw : resolve(realRoot, topLevelRaw),
        );
        const resolvedCommon = resolveRealSafe(
          isAbsolute(commonDirRaw) ? commonDirRaw : resolve(realRoot, commonDirRaw),
        );

        const checkoutId = sha256Hex(normalizeIdentityKey(realRoot)).slice(0, 16);
        const familyId = sha256Hex(normalizeIdentityKey(resolvedCommon || resolvedTop)).slice(0, 16);
        const headSha = headRaw !== null && /^[0-9a-f]{7,40}$/i.test(headRaw) ? headRaw : null;

        return {
          checkoutId,
          familyId,
          commonGitDir: resolvedCommon.replaceAll("\\", "/"),
          headSha,
        };
      }
    }
  } catch {
    // Non-git directory or git unavailable — use deterministic realpath fallback
  }

  return {
    checkoutId: fallbackHash,
    familyId: fallbackHash,
    commonGitDir: null,
    headSha: null,
  };
}

function isGeneratedPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.includes("/generated/") ||
    lower.startsWith("generated/") ||
    lower.includes("/.generated/") ||
    lower.startsWith(".generated/") ||
    lower.endsWith(".gen.ts") ||
    lower.endsWith(".gen.js") ||
    lower.endsWith(".generated.ts") ||
    lower.endsWith(".pb.go") ||
    lower.endsWith("_pb2.py") ||
    lower.endsWith(".d.ts")
  );
}

function isTestPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    lower.startsWith("tests/") ||
    lower.startsWith("test/") ||
    lower.includes("/tests/") ||
    lower.includes("/test/") ||
    lower.includes("/__tests__/") ||
    /\.(?:test|spec)\.[a-z0-9]+$/i.test(lower) ||
    lower.endsWith("_test.go") ||
    lower.endsWith("_test.py") ||
    /\/test_[^/]+\.py$/i.test(`/${lower}`)
  );
}

function hasBinaryBytes(buf: Uint8Array): boolean {
  const limit = Math.min(buf.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

interface ExistingFileRow {
  readonly rel_path: string;
  readonly content_sha256: string;
  readonly size_bytes: number;
  readonly mtime_ms: number;
  readonly language: string;
  readonly is_generated: number;
  readonly is_test: number;
}

interface BlobCacheRow {
  readonly content_sha256: string;
  readonly extractor_version: string;
  readonly language: string;
  readonly line_count: number;
  readonly byte_size: number;
  readonly surface_sha: string;
  readonly ref_bloom_hex: string;
  readonly parse_status: string;
  readonly extracted_json: string;
}

interface DbSnapshotRow {
  readonly checkout_id: string;
  readonly root_path: string;
  readonly common_git_dir: string | null;
  readonly head_sha: string | null;
  readonly indexed_at: number;
  readonly file_count: number;
  readonly node_count: number;
  readonly edge_count: number;
  readonly missed_count: number;
}

interface DbNodeRow {
  readonly checkout_id: string;
  readonly node_id: string;
  readonly kind: string;
  readonly name: string;
  readonly name_lower: string;
  readonly qualified_name: string;
  readonly rel_path: string;
  readonly language: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly signature: string;
  readonly docstring: string | null;
  readonly return_type: string | null;
  readonly is_exported: number;
}

interface DbEdgeRow {
  readonly checkout_id: string;
  readonly source_id: string;
  readonly target_id: string;
  readonly kind: string;
  readonly provenance: string;
  readonly confidence: number;
  readonly call_line: number;
}

interface DbUnresolvedRow {
  readonly checkout_id: string;
  readonly from_node_id: string;
  readonly ref_name: string;
  readonly ref_kind: string;
  readonly receiver_hint: string | null;
  readonly name_tail: string;
  readonly rel_path: string;
  readonly call_line: number;
}

interface DbMissedRow {
  readonly checkout_id: string;
  readonly rel_path: string;
  readonly reason: string;
  readonly detail: string | null;
}

function mapCheckoutFileRow(checkoutId: string, row: ExistingFileRow): CheckoutFileRow {
  return {
    checkoutId,
    relPath: row.rel_path,
    contentSha256: row.content_sha256,
    sizeBytes: row.size_bytes,
    mtimeMs: row.mtime_ms,
    language: row.language,
    isGenerated: row.is_generated !== 0,
    isTest: row.is_test !== 0,
  };
}

function mapNodeRow(row: DbNodeRow): SymbolNodeRow {
  return {
    checkoutId: row.checkout_id,
    nodeId: row.node_id,
    kind: row.kind as SymbolKind,
    name: row.name,
    nameLower: row.name_lower,
    qualifiedName: row.qualified_name,
    relPath: row.rel_path,
    language: row.language,
    startLine: row.start_line,
    endLine: row.end_line,
    signature: row.signature,
    docstring: row.docstring,
    returnType: row.return_type,
    isExported: row.is_exported !== 0,
  };
}

function mapEdgeRow(row: DbEdgeRow): SymbolEdgeRow {
  return {
    checkoutId: row.checkout_id,
    sourceId: row.source_id,
    targetId: row.target_id,
    kind: row.kind as EdgeKind,
    provenance: row.provenance as EdgeProvenance,
    confidence: row.confidence,
    callLine: row.call_line,
  };
}

function mapUnresolvedRow(row: DbUnresolvedRow): UnresolvedRefRow {
  return {
    checkoutId: row.checkout_id,
    fromNodeId: row.from_node_id,
    refName: row.ref_name,
    refKind: row.ref_kind as EdgeKind,
    receiverHint: row.receiver_hint,
    nameTail: row.name_tail,
    relPath: row.rel_path,
    callLine: row.call_line,
  };
}

function mapMissedRow(row: DbMissedRow): MissedFileRow {
  return {
    checkoutId: row.checkout_id,
    relPath: row.rel_path,
    reason: row.reason as MissedReason,
    detail: row.detail,
  };
}

function buildSafeFtsMatchQuery(tokens: readonly string[]): string | null {
  const quotedTerms: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const subTokens = raw
      .split(/[^A-Za-z0-9_]+/)
      .filter((part) => part.length > 0 && /[A-Za-z0-9]/.test(part));

    for (const part of subTokens) {
      const lower = part.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        quotedTerms.push(`"${part}"`);
      }
    }
  }
  if (quotedTerms.length === 0) {
    return null;
  }
  return quotedTerms.join(" OR ");
}

function deleteCorruptDbFiles(dbPath: string): void {
  if (dbPath === ":memory:") {
    return;
  }
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const target = `${dbPath}${suffix}`;
    try {
      if (existsSync(target)) {
        rmSync(target, { force: true });
      }
    } catch {
      // ignore unlink error
    }
  }
}

export class SqliteGraphStore {
  readonly dbPath: string;
  readonly readonlyMode: boolean;
  private db: Database;

  constructor(dbPath: string, options: SqliteGraphStoreOptions = {}) {
    this.dbPath = dbPath;
    this.readonlyMode = options.readonly === true;
    this.db = this.openDatabaseWithRecovery();
  }

  private openDatabaseWithRecovery(): Database {
    if (this.dbPath !== ":memory:" && !this.readonlyMode) {
      mkdirSync(dirname(resolve(this.dbPath)), { recursive: true });
    }

    const tryOpen = (): Database => {
      const db = this.readonlyMode
        ? new Database(this.dbPath, { readonly: true })
        : new Database(this.dbPath, { create: true });
      try {
        applyCodeGraphPragmas(db, this.readonlyMode);
        const quick = db.query<{ quick_check?: string; integrity_check?: string }, []>("PRAGMA quick_check(1)").get();
        const verdict = quick?.quick_check ?? quick?.integrity_check ?? "ok";
        if (verdict.toLowerCase() !== "ok") {
          throw new Error(`SQLite quick_check failed: ${verdict}`);
        }
        if (!this.readonlyMode) {
          ensureCodeGraphSchema(db);
        }
        return db;
      } catch (err) {
        try {
          db.close(false);
        } catch {
          // ignore close failure
        }
        throw err;
      }
    };

    try {
      return tryOpen();
    } catch (err) {
      if (this.readonlyMode || this.dbPath === ":memory:") {
        throw err;
      }
      deleteCorruptDbFiles(this.dbPath);
      return tryOpen();
    }
  }

  async indexCheckout(options: IndexCheckoutOptions): Promise<IndexCheckoutResult> {
    if (this.readonlyMode) {
      throw new Error("Cannot call indexCheckout on a readonly SqliteGraphStore");
    }

    const rootReal = resolveRealSafe(options.rootPath);
    const gitId = await gitCheckoutIdentity(rootReal);
    const checkoutId = options.checkoutId ?? gitId.checkoutId;
    const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;

    // Load previous checkout state for fast (sizeBytes, mtimeMs) reuse & earlyCutoff detection.
    const previousSnapshot = this.getSnapshot(checkoutId);
    const previousFiles = new Map<string, ExistingFileRow>();
    const prevSurfaceByPath = new Map<string, string>();

    if (previousSnapshot !== null) {
      const rows = this.db
        .query<
          ExistingFileRow & { readonly surface_sha: string | null },
          [string]
        >(
          `SELECT cf.rel_path, cf.content_sha256, cf.size_bytes, cf.mtime_ms, cf.language, cf.is_generated, cf.is_test,
                  fb.surface_sha
             FROM checkout_files cf
             LEFT JOIN file_blobs fb ON fb.content_sha256 = cf.content_sha256
            WHERE cf.checkout_id = ?`,
        )
        .all(checkoutId);

      for (const row of rows) {
        previousFiles.set(row.rel_path, row);
        if (row.surface_sha !== null) {
          prevSurfaceByPath.set(row.rel_path, row.surface_sha);
        }
      }
    }

    // Walk filesystem deterministically, enforcing SEARCH_SKIPPED + EXTRA_SKIPPED_DIRS + holdsSecrets.
    const maybeYield = newSliceYielder();
    const candidateRelPaths = await walkCandidateFiles(rootReal, maybeYield);

    const selectBlobStmt = this.db.query<BlobCacheRow, [string]>(
      `SELECT content_sha256, extractor_version, language, line_count, byte_size,
              surface_sha, ref_bloom_hex, parse_status, extracted_json
         FROM file_blobs
        WHERE content_sha256 = ?`,
    );

    const newBlobs: BlobCacheRow[] = [];
    const newExtractedBySha = new Map<string, ExtractedFile>();
    const nextCheckoutFiles: CheckoutFileRow[] = [];
    const extractedFiles = new Map<string, ExtractedFile>();
    const newSurfaceByPath = new Map<string, string>();
    const missedFiles: MissedFileRow[] = [];
    const diskTextsForSynthesizers = new Map<string, string>();
    const needSynthesizerTexts = (options.synthesizers?.length ?? 0) > 0;

    let cacheHits = 0;
    let parsedFiles = 0;

    for (const relPath of candidateRelPaths) {
      await maybeYield();
      if (holdsSecrets(relPath)) {
        continue;
      }

      const absPath = join(rootReal, relPath);
      let stat;
      try {
        stat = statSync(absPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) {
        continue;
      }

      const sizeBytes = stat.size;
      const mtimeMs = Math.trunc(stat.mtimeMs);

      if (sizeBytes > maxFileBytes) {
        missedFiles.push({
          checkoutId,
          relPath,
          reason: MissedReason.TooLarge,
          detail: `File size ${sizeBytes} exceeds maxFileBytes ${maxFileBytes}`,
        });
        continue;
      }

      const prevRow = previousFiles.get(relPath);
      let contentSha: string | null = null;
      let rawBytes: Uint8Array | null = null;
      let textContent: string | null = null;

      // Fast stat check: reuse content_sha256 without hashing disk if (relPath, sizeBytes, mtimeMs) matches!
      if (
        prevRow !== undefined &&
        prevRow.size_bytes === sizeBytes &&
        prevRow.mtime_ms === mtimeMs
      ) {
        contentSha = prevRow.content_sha256;
      } else {
        try {
          rawBytes = readFileSync(absPath);
        } catch {
          continue;
        }
        if (hasBinaryBytes(rawBytes)) {
          missedFiles.push({
            checkoutId,
            relPath,
            reason: MissedReason.Binary,
            detail: "NUL byte detected in first 4KB",
          });
          continue;
        }
        contentSha = sha256Hex(rawBytes);
      }

      // Look up content-addressed blob in `file_blobs` (including from other worktrees or newly added in this run)
      const existingBlob = selectBlobStmt.get(contentSha);
      const inRunExtracted = newExtractedBySha.get(contentSha);
      let extracted: ExtractedFile;

      if (inRunExtracted !== undefined) {
        cacheHits += 1;
        extracted = inRunExtracted;
        if (needSynthesizerTexts) {
          if (rawBytes !== null) {
            diskTextsForSynthesizers.set(relPath, Buffer.from(rawBytes).toString("utf8"));
          } else {
            try {
              diskTextsForSynthesizers.set(relPath, readFileSync(absPath, "utf8"));
            } catch {
              // ignore
            }
          }
        }
      } else if (existingBlob !== null && existingBlob.extractor_version === options.extractorVersion) {
        cacheHits += 1;
        extracted = JSON.parse(existingBlob.extracted_json) as ExtractedFile;
        if (needSynthesizerTexts) {
          if (rawBytes !== null) {
            diskTextsForSynthesizers.set(relPath, Buffer.from(rawBytes).toString("utf8"));
          } else {
            try {
              diskTextsForSynthesizers.set(relPath, readFileSync(absPath, "utf8"));
            } catch {
              // ignore
            }
          }
        }
      } else {
        if (rawBytes === null) {
          try {
            rawBytes = readFileSync(absPath);
          } catch {
            continue;
          }
          if (hasBinaryBytes(rawBytes)) {
            missedFiles.push({
              checkoutId,
              relPath,
              reason: MissedReason.Binary,
              detail: "NUL byte detected in first 4KB",
            });
            continue;
          }
          contentSha = sha256Hex(rawBytes);
        }

        const recheckedInRun = newExtractedBySha.get(contentSha);
        const rechecked = selectBlobStmt.get(contentSha);
        if (recheckedInRun !== undefined) {
          cacheHits += 1;
          extracted = recheckedInRun;
          if (needSynthesizerTexts) {
            diskTextsForSynthesizers.set(relPath, Buffer.from(rawBytes).toString("utf8"));
          }
        } else if (rechecked !== null && rechecked.extractor_version === options.extractorVersion) {
          cacheHits += 1;
          extracted = JSON.parse(rechecked.extracted_json) as ExtractedFile;
          if (needSynthesizerTexts) {
            diskTextsForSynthesizers.set(relPath, Buffer.from(rawBytes).toString("utf8"));
          }
        } else {
          textContent = Buffer.from(rawBytes).toString("utf8");
          if (needSynthesizerTexts) {
            diskTextsForSynthesizers.set(relPath, textContent);
          }
          extracted = options.extract(relPath, textContent);
          parsedFiles += 1;
          newExtractedBySha.set(contentSha, extracted);
          newBlobs.push({
            content_sha256: contentSha,
            extractor_version: options.extractorVersion,
            language: extracted.language,
            line_count: extracted.lineCount,
            byte_size: rawBytes.byteLength,
            surface_sha: extracted.surfaceSha,
            ref_bloom_hex: extracted.refBloomHex,
            parse_status: extracted.parseStatus,
            extracted_json: JSON.stringify(extracted),
          });
        }
      }

      if (extracted.parseStatus === ParseStatus.Unsupported) {
        continue;
      }
      if (extracted.parseStatus === ParseStatus.SkippedLarge) {
        missedFiles.push({
          checkoutId,
          relPath,
          reason: MissedReason.TooLarge,
          detail: extracted.parseError ?? null,
        });
        continue;
      }
      if (extracted.parseStatus === ParseStatus.Partial) {
        missedFiles.push({
          checkoutId,
          relPath,
          reason: MissedReason.ParseError,
          detail: extracted.parseError ?? "Partial parse",
        });
      }

      extractedFiles.set(relPath, extracted);
      newSurfaceByPath.set(relPath, extracted.surfaceSha);
      nextCheckoutFiles.push({
        checkoutId,
        relPath,
        contentSha256: contentSha,
        sizeBytes,
        mtimeMs,
        language: extracted.language,
        isGenerated: isGeneratedPath(relPath),
        isTest: isTestPath(relPath),
      });
    }

    // Evaluate `earlyCutoff` optimization:
    // Previously indexed, 1..K files changed, NO files added/deleted, and EVERY changed file's new surfaceSha equals previous surface_sha!
    let earlyCutoff = false;
    if (previousSnapshot !== null && previousFiles.size === nextCheckoutFiles.length && previousFiles.size > 0) {
      let sameFileSet = true;
      let changedCount = 0;
      let allChangedSurfacesEqual = true;

      for (const cf of nextCheckoutFiles) {
        const prev = previousFiles.get(cf.relPath);
        if (prev === undefined) {
          sameFileSet = false;
          break;
        }
        if (prev.content_sha256 !== cf.contentSha256) {
          changedCount += 1;
          const prevSurface = prevSurfaceByPath.get(cf.relPath);
          const nextSurface = newSurfaceByPath.get(cf.relPath);
          if (prevSurface === undefined || nextSurface === undefined || prevSurface !== nextSurface) {
            allChangedSurfacesEqual = false;
          }
        }
      }

      if (sameFileSet && changedCount >= 1 && allChangedSurfacesEqual) {
        earlyCutoff = true;
      }
    }

    // Cross-file resolution (fast in-memory over deserialized `ExtractedFile`s)
    const workspacePackages = discoverWorkspacePackages(rootReal);
    const resolved = resolveCheckoutGraph({
      checkoutId,
      files: extractedFiles,
      workspacePackages,
    });

    // Optional framework synthesizers
    const allEdges = [...resolved.edges];
    if (options.synthesizers !== undefined && options.synthesizers.length > 0) {
      const edgeKeys = new Set(
        allEdges.map((e) => `${e.sourceId}\0${e.targetId}\0${e.kind}\0${e.callLine}`),
      );
      for (const synth of options.synthesizers) {
        const extra = synth.synthesize({
          checkoutId,
          nodes: resolved.nodes,
          edges: allEdges,
          unresolvedRefs: resolved.unresolvedRefs,
          fileTexts: diskTextsForSynthesizers,
        });
        for (const edge of extra) {
          const key = `${edge.sourceId}\0${edge.targetId}\0${edge.kind}\0${edge.callLine}`;
          if (!edgeKeys.has(key)) {
            edgeKeys.add(key);
            allEdges.push(edge);
          }
        }
      }
    }

    // Collect `name_segments` rows deterministically
    const nameSegmentPairs: Array<readonly [string, string]> = [];
    const seenSegments = new Set<string>();
    for (const node of resolved.nodes) {
      const segments = splitNameSegments(node.name);
      for (const seg of segments) {
        const segKey = `${seg}\0${node.nameLower}`;
        if (!seenSegments.has(segKey)) {
          seenSegments.add(segKey);
          nameSegmentPairs.push([seg, node.nameLower]);
        }
      }
    }

    const builtAt = Date.now();
    const snapshot: IndexSnapshot = {
      checkoutId,
      rootPath: rootReal.replaceAll("\\", "/"),
      commonGitDir: gitId.commonGitDir,
      headSha: gitId.headSha,
      fileCount: nextCheckoutFiles.length,
      nodeCount: resolved.nodes.length,
      edgeCount: allEdges.length,
      missedCount: missedFiles.length,
      builtAt,
    };

    // Persist everything in one atomic `BEGIN IMMEDIATE ... COMMIT` transaction.
    const upsertBlobStmt = this.db.prepare(
      `INSERT INTO file_blobs (
         content_sha256, extractor_version, language, line_count, byte_size,
         surface_sha, ref_bloom_hex, parse_status, extracted_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(content_sha256) DO UPDATE SET
         extractor_version = excluded.extractor_version,
         language = excluded.language,
         line_count = excluded.line_count,
         byte_size = excluded.byte_size,
         surface_sha = excluded.surface_sha,
         ref_bloom_hex = excluded.ref_bloom_hex,
         parse_status = excluded.parse_status,
         extracted_json = excluded.extracted_json`,
    );

    const upsertCheckoutStmt = this.db.prepare(
      `INSERT INTO checkouts (
         checkout_id, root_path, common_git_dir, head_sha, indexed_at,
         file_count, node_count, edge_count, missed_count
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(checkout_id) DO UPDATE SET
         root_path = excluded.root_path,
         common_git_dir = excluded.common_git_dir,
         head_sha = excluded.head_sha,
         indexed_at = excluded.indexed_at,
         file_count = excluded.file_count,
         node_count = excluded.node_count,
         edge_count = excluded.edge_count,
         missed_count = excluded.missed_count`,
    );

    const insertFileStmt = this.db.prepare(
      `INSERT INTO checkout_files (
         checkout_id, rel_path, content_sha256, size_bytes, mtime_ms, language, is_generated, is_test
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertNodeStmt = this.db.prepare(
      `INSERT INTO symbol_nodes (
         checkout_id, node_id, kind, name, name_lower, qualified_name, rel_path,
         language, start_line, end_line, signature, docstring, return_type, is_exported
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertFtsStmt = this.db.prepare(
      `INSERT INTO symbol_fts (
         checkout_id, node_id, name, name_tokens, qualified_name, signature, docstring, rel_path
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertSegmentStmt = this.db.prepare(
      `INSERT OR IGNORE INTO name_segments (checkout_id, segment, name_lower) VALUES (?, ?, ?)`,
    );

    const insertEdgeStmt = this.db.prepare(
      `INSERT OR REPLACE INTO symbol_edges (
         checkout_id, source_id, target_id, kind, provenance, confidence, call_line
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertUnresolvedStmt = this.db.prepare(
      `INSERT OR REPLACE INTO unresolved_refs (
         checkout_id, from_node_id, ref_name, ref_kind, receiver_hint, name_tail, rel_path, call_line
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertMissedStmt = this.db.prepare(
      `INSERT OR REPLACE INTO missed_files (checkout_id, rel_path, reason, detail) VALUES (?, ?, ?, ?)`,
    );

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.run(
        "INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ["extractor_version", options.extractorVersion],
      );

      for (const blob of newBlobs) {
        upsertBlobStmt.run(
          blob.content_sha256,
          blob.extractor_version,
          blob.language,
          blob.line_count,
          blob.byte_size,
          blob.surface_sha,
          blob.ref_bloom_hex,
          blob.parse_status,
          blob.extracted_json,
        );
      }

      // Clear previous materialized rows for this checkoutId only (preserving sibling worktrees & shared file_blobs!)
      this.db.run("DELETE FROM checkout_files WHERE checkout_id = ?", [checkoutId]);
      this.db.run("DELETE FROM symbol_nodes WHERE checkout_id = ?", [checkoutId]);
      this.db.run("DELETE FROM symbol_fts WHERE checkout_id = ?", [checkoutId]);
      this.db.run("DELETE FROM name_segments WHERE checkout_id = ?", [checkoutId]);
      this.db.run("DELETE FROM symbol_edges WHERE checkout_id = ?", [checkoutId]);
      this.db.run("DELETE FROM unresolved_refs WHERE checkout_id = ?", [checkoutId]);
      this.db.run("DELETE FROM missed_files WHERE checkout_id = ?", [checkoutId]);

      upsertCheckoutStmt.run(
        snapshot.checkoutId,
        snapshot.rootPath,
        snapshot.commonGitDir,
        snapshot.headSha,
        snapshot.builtAt,
        snapshot.fileCount,
        snapshot.nodeCount,
        snapshot.edgeCount,
        snapshot.missedCount,
      );

      for (const cf of nextCheckoutFiles) {
        insertFileStmt.run(
          cf.checkoutId,
          cf.relPath,
          cf.contentSha256,
          cf.sizeBytes,
          cf.mtimeMs,
          cf.language,
          cf.isGenerated ? 1 : 0,
          cf.isTest ? 1 : 0,
        );
      }

      for (const node of resolved.nodes) {
        insertNodeStmt.run(
          node.checkoutId,
          node.nodeId,
          node.kind,
          node.name,
          node.nameLower,
          node.qualifiedName,
          node.relPath,
          node.language,
          node.startLine,
          node.endLine,
          node.signature,
          node.docstring,
          node.returnType,
          node.isExported ? 1 : 0,
        );

        const nameTokens = splitNameSegments(node.name).join(" ");
        insertFtsStmt.run(
          node.checkoutId,
          node.nodeId,
          node.name,
          nameTokens,
          node.qualifiedName,
          node.signature,
          node.docstring ?? "",
          node.relPath,
        );
      }

      for (const [seg, nameLower] of nameSegmentPairs) {
        insertSegmentStmt.run(checkoutId, seg, nameLower);
      }

      for (const edge of allEdges) {
        insertEdgeStmt.run(
          edge.checkoutId,
          edge.sourceId,
          edge.targetId,
          edge.kind,
          edge.provenance,
          edge.confidence,
          edge.callLine,
        );
      }

      for (const uref of resolved.unresolvedRefs) {
        insertUnresolvedStmt.run(
          uref.checkoutId,
          uref.fromNodeId,
          uref.refName,
          uref.refKind,
          uref.receiverHint,
          uref.nameTail,
          uref.relPath,
          uref.callLine,
        );
      }

      for (const missed of missedFiles) {
        insertMissedStmt.run(missed.checkoutId, missed.relPath, missed.reason, missed.detail);
      }

      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    } finally {
      for (const stmt of [
        selectBlobStmt,
        upsertBlobStmt,
        upsertCheckoutStmt,
        insertFileStmt,
        insertNodeStmt,
        insertFtsStmt,
        insertSegmentStmt,
        insertEdgeStmt,
        insertUnresolvedStmt,
        insertMissedStmt,
      ]) {
        try {
          stmt.finalize();
        } catch {
          // ignore finalize error
        }
      }
    }

    return {
      snapshot,
      cacheHits,
      parsedFiles,
      earlyCutoff,
    };
  }

  getSnapshot(checkoutId: string): IndexSnapshot | null {
    const row = this.db
      .query<DbSnapshotRow, [string]>(
        `SELECT checkout_id, root_path, common_git_dir, head_sha, indexed_at,
                file_count, node_count, edge_count, missed_count
           FROM checkouts
          WHERE checkout_id = ?`,
      )
      .get(checkoutId);
    if (row === null) {
      return null;
    }
    return {
      checkoutId: row.checkout_id,
      rootPath: row.root_path,
      commonGitDir: row.common_git_dir,
      headSha: row.head_sha,
      fileCount: row.file_count,
      nodeCount: row.node_count,
      edgeCount: row.edge_count,
      missedCount: row.missed_count,
      builtAt: row.indexed_at,
    };
  }

  getCheckoutFile(checkoutId: string, relPath: string): CheckoutFileRow | null {
    const norm = relPath.replaceAll("\\", "/");
    const row = this.db
      .query<ExistingFileRow, [string, string]>(
        `SELECT rel_path, content_sha256, size_bytes, mtime_ms, language, is_generated, is_test
           FROM checkout_files
          WHERE checkout_id = ? AND rel_path = ?`,
      )
      .get(checkoutId, norm);
    return row === null ? null : mapCheckoutFileRow(checkoutId, row);
  }

  listCheckoutFiles(checkoutId: string, prefix?: string): readonly CheckoutFileRow[] {
    if (prefix === undefined || prefix === "" || prefix === ".") {
      const rows = this.db
        .query<ExistingFileRow, [string]>(
          `SELECT rel_path, content_sha256, size_bytes, mtime_ms, language, is_generated, is_test
             FROM checkout_files
            WHERE checkout_id = ?
            ORDER BY rel_path ASC`,
        )
        .all(checkoutId);
      return rows.map((r) => mapCheckoutFileRow(checkoutId, r));
    }

    const cleanPrefix = prefix.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
    const rows = this.db
      .query<ExistingFileRow, [string, string, string, string]>(
        `SELECT rel_path, content_sha256, size_bytes, mtime_ms, language, is_generated, is_test
           FROM checkout_files
          WHERE checkout_id = ? AND (rel_path = ? OR substr(rel_path, 1, length(?) + 1) = ? || '/')
          ORDER BY rel_path ASC`,
      )
      .all(checkoutId, cleanPrefix, cleanPrefix, cleanPrefix);
    return rows.map((r) => mapCheckoutFileRow(checkoutId, r));
  }

  getNodesInFile(checkoutId: string, relPath: string): readonly SymbolNodeRow[] {
    const norm = relPath.replaceAll("\\", "/");
    const rows = this.db
      .query<DbNodeRow, [string, string]>(
        `SELECT checkout_id, node_id, kind, name, name_lower, qualified_name, rel_path,
                language, start_line, end_line, signature, docstring, return_type, is_exported
           FROM symbol_nodes
          WHERE checkout_id = ? AND rel_path = ?
          ORDER BY start_line ASC, node_id ASC`,
      )
      .all(checkoutId, norm);
    return rows.map(mapNodeRow);
  }

  findNodesByExactName(checkoutId: string, name: string): readonly SymbolNodeRow[] {
    const lower = name.toLowerCase();
    const rows = this.db
      .query<DbNodeRow, [string, string, string]>(
        `SELECT checkout_id, node_id, kind, name, name_lower, qualified_name, rel_path,
                language, start_line, end_line, signature, docstring, return_type, is_exported
           FROM symbol_nodes
          WHERE checkout_id = ? AND name_lower = ?
          ORDER BY CASE WHEN name = ? THEN 0 ELSE 1 END, is_exported DESC, rel_path ASC, start_line ASC`,
      )
      .all(checkoutId, lower, name);
    return rows.map(mapNodeRow);
  }

  expandNameSegments(checkoutId: string, segments: readonly string[], limit = 50): readonly string[] {
    const cleaned = [...new Set(segments.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0))];
    if (cleaned.length === 0 || limit <= 0) {
      return [];
    }

    const counts = new Map<string, number>();
    for (let i = 0; i < cleaned.length; i += SQLITE_BATCH_CHUNK) {
      const batch = cleaned.slice(i, i + SQLITE_BATCH_CHUNK);
      const placeholders = batch.map(() => "?").join(", ");
      const rows = this.db
        .query<{ readonly name_lower: string; readonly hit_count: number }, string[]>(
          `SELECT name_lower, COUNT(*) AS hit_count
             FROM name_segments
            WHERE checkout_id = ? AND segment IN (${placeholders})
            GROUP BY name_lower`,
        )
        .all(checkoutId, ...batch);

      for (const row of rows) {
        counts.set(row.name_lower, (counts.get(row.name_lower) ?? 0) + row.hit_count);
      }
    }

    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([nameLower]) => nameLower);
  }

  searchFts(
    checkoutId: string,
    tokens: readonly string[],
    limit = 30,
  ): readonly { readonly node: SymbolNodeRow; readonly bm25Score: number }[] {
    if (limit <= 0) {
      return [];
    }
    const matchExpr = buildSafeFtsMatchQuery(tokens);
    if (matchExpr === null) {
      return [];
    }

    const rows = this.db
      .query<DbNodeRow & { readonly raw_bm25: number }, [string, string, number]>(
        `SELECT sn.checkout_id, sn.node_id, sn.kind, sn.name, sn.name_lower, sn.qualified_name,
                sn.rel_path, sn.language, sn.start_line, sn.end_line, sn.signature,
                sn.docstring, sn.return_type, sn.is_exported,
                bm25(symbol_fts, 0.0, 0.0, 20.0, 10.0, 6.0, 2.0, 1.5, 1.0) AS raw_bm25
           FROM symbol_fts
           JOIN symbol_nodes sn
             ON sn.checkout_id = symbol_fts.checkout_id
            AND sn.node_id = symbol_fts.node_id
          WHERE symbol_fts MATCH ? AND symbol_fts.checkout_id = ?
          ORDER BY raw_bm25 ASC, sn.is_exported DESC, sn.node_id ASC
          LIMIT ?`,
      )
      .all(matchExpr, checkoutId, limit);

    // SQLite FTS5 `bm25()` returns negative numbers (more negative = better match).
    // Convert to positive higher-is-better score while keeping exact BM25 ranking!
    return rows.map((row) => ({
      node: mapNodeRow(row),
      bm25Score: Math.max(0, -row.raw_bm25),
    }));
  }

  getEdgesForNodes(
    checkoutId: string,
    nodeIds: readonly string[],
    direction: "outgoing" | "incoming" | "both",
  ): readonly SymbolEdgeRow[] {
    const uniqueIds = [...new Set(nodeIds)];
    if (uniqueIds.length === 0) {
      return [];
    }

    const edgeMap = new Map<string, SymbolEdgeRow>();
    const addRows = (rows: readonly DbEdgeRow[]): void => {
      for (const row of rows) {
        const mapped = mapEdgeRow(row);
        const key = `${mapped.sourceId}\0${mapped.targetId}\0${mapped.kind}\0${mapped.callLine}`;
        edgeMap.set(key, mapped);
      }
    };

    for (let i = 0; i < uniqueIds.length; i += SQLITE_BATCH_CHUNK) {
      const batch = uniqueIds.slice(i, i + SQLITE_BATCH_CHUNK);
      const placeholders = batch.map(() => "?").join(", ");

      if (direction === "outgoing" || direction === "both") {
        const outRows = this.db
          .query<DbEdgeRow, string[]>(
            `SELECT checkout_id, source_id, target_id, kind, provenance, confidence, call_line
               FROM symbol_edges
              WHERE checkout_id = ? AND source_id IN (${placeholders})`,
          )
          .all(checkoutId, ...batch);
        addRows(outRows);
      }

      if (direction === "incoming" || direction === "both") {
        const inRows = this.db
          .query<DbEdgeRow, string[]>(
            `SELECT checkout_id, source_id, target_id, kind, provenance, confidence, call_line
               FROM symbol_edges
              WHERE checkout_id = ? AND target_id IN (${placeholders})`,
          )
          .all(checkoutId, ...batch);
        addRows(inRows);
      }
    }

    return [...edgeMap.values()].sort(
      (a, b) =>
        a.sourceId.localeCompare(b.sourceId) ||
        a.targetId.localeCompare(b.targetId) ||
        a.kind.localeCompare(b.kind) ||
        a.callLine - b.callLine,
    );
  }

  getNodesByIds(checkoutId: string, nodeIds: readonly string[]): readonly SymbolNodeRow[] {
    const uniqueIds = [...new Set(nodeIds)];
    if (uniqueIds.length === 0) {
      return [];
    }

    const byId = new Map<string, SymbolNodeRow>();
    for (let i = 0; i < uniqueIds.length; i += SQLITE_BATCH_CHUNK) {
      const batch = uniqueIds.slice(i, i + SQLITE_BATCH_CHUNK);
      const placeholders = batch.map(() => "?").join(", ");
      const rows = this.db
        .query<DbNodeRow, string[]>(
          `SELECT checkout_id, node_id, kind, name, name_lower, qualified_name, rel_path,
                  language, start_line, end_line, signature, docstring, return_type, is_exported
             FROM symbol_nodes
            WHERE checkout_id = ? AND node_id IN (${placeholders})`,
        )
        .all(checkoutId, ...batch);

      for (const row of rows) {
        byId.set(row.node_id, mapNodeRow(row));
      }
    }

    const result: SymbolNodeRow[] = [];
    for (const id of uniqueIds) {
      const node = byId.get(id);
      if (node !== undefined) {
        result.push(node);
      }
    }
    return result;
  }

  getUnresolvedRefs(
    checkoutId: string,
    filter?: { readonly fromNodeIds?: readonly string[]; readonly relPath?: string },
  ): readonly UnresolvedRefRow[] {
    const relPathFilter = filter?.relPath !== undefined ? filter.relPath.replaceAll("\\", "/") : undefined;
    const fromIds = filter?.fromNodeIds !== undefined ? [...new Set(filter.fromNodeIds)] : undefined;

    if (fromIds !== undefined) {
      if (fromIds.length === 0) {
        return [];
      }
      const collected: UnresolvedRefRow[] = [];
      for (let i = 0; i < fromIds.length; i += SQLITE_BATCH_CHUNK) {
        const batch = fromIds.slice(i, i + SQLITE_BATCH_CHUNK);
        const placeholders = batch.map(() => "?").join(", ");
        const sql =
          relPathFilter !== undefined
            ? `SELECT checkout_id, from_node_id, ref_name, ref_kind, receiver_hint, name_tail, rel_path, call_line
                 FROM unresolved_refs
                WHERE checkout_id = ? AND rel_path = ? AND from_node_id IN (${placeholders})
                ORDER BY rel_path ASC, call_line ASC, ref_name ASC`
            : `SELECT checkout_id, from_node_id, ref_name, ref_kind, receiver_hint, name_tail, rel_path, call_line
                 FROM unresolved_refs
                WHERE checkout_id = ? AND from_node_id IN (${placeholders})
                ORDER BY rel_path ASC, call_line ASC, ref_name ASC`;
        const params =
          relPathFilter !== undefined ? [checkoutId, relPathFilter, ...batch] : [checkoutId, ...batch];
        const rows = this.db.query<DbUnresolvedRow, string[]>(sql).all(...params);
        for (const r of rows) {
          collected.push(mapUnresolvedRow(r));
        }
      }
      return collected;
    }

    if (relPathFilter !== undefined) {
      const rows = this.db
        .query<DbUnresolvedRow, [string, string]>(
          `SELECT checkout_id, from_node_id, ref_name, ref_kind, receiver_hint, name_tail, rel_path, call_line
             FROM unresolved_refs
            WHERE checkout_id = ? AND rel_path = ?
            ORDER BY call_line ASC, ref_name ASC`,
        )
        .all(checkoutId, relPathFilter);
      return rows.map(mapUnresolvedRow);
    }

    const rows = this.db
      .query<DbUnresolvedRow, [string]>(
        `SELECT checkout_id, from_node_id, ref_name, ref_kind, receiver_hint, name_tail, rel_path, call_line
           FROM unresolved_refs
          WHERE checkout_id = ?
          ORDER BY rel_path ASC, call_line ASC, ref_name ASC`,
      )
      .all(checkoutId);
    return rows.map(mapUnresolvedRow);
  }

  getMissedFiles(checkoutId: string, filterPaths?: readonly string[]): readonly MissedFileRow[] {
    if (filterPaths !== undefined) {
      const cleaned = [...new Set(filterPaths.map((p) => p.replaceAll("\\", "/")))];
      if (cleaned.length === 0) {
        return [];
      }
      const collected: MissedFileRow[] = [];
      for (let i = 0; i < cleaned.length; i += SQLITE_BATCH_CHUNK) {
        const batch = cleaned.slice(i, i + SQLITE_BATCH_CHUNK);
        const placeholders = batch.map(() => "?").join(", ");
        const rows = this.db
          .query<DbMissedRow, string[]>(
            `SELECT checkout_id, rel_path, reason, detail
               FROM missed_files
              WHERE checkout_id = ? AND rel_path IN (${placeholders})
              ORDER BY rel_path ASC`,
          )
          .all(checkoutId, ...batch);
        for (const r of rows) {
          collected.push(mapMissedRow(r));
        }
      }
      return collected;
    }

    const rows = this.db
      .query<DbMissedRow, [string]>(
        `SELECT checkout_id, rel_path, reason, detail
           FROM missed_files
          WHERE checkout_id = ?
          ORDER BY rel_path ASC`,
      )
      .all(checkoutId);
    return rows.map(mapMissedRow);
  }

  close(): void {
    try {
      if (!this.readonlyMode) {
        this.db.exec("PRAGMA optimize");
      }
    } catch {
      // ignore optimize failure on closed handle
    }
    this.db.close(false);
  }
}

async function walkCandidateFiles(rootReal: string, maybeYield: () => Promise<void>): Promise<readonly string[]> {
  const results: string[] = [];

  async function visitDir(currentAbs: string): Promise<void> {
    await maybeYield();
    let entries;
    try {
      entries = readdirSync(currentAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const name = entry.name;
      const fullPath = join(currentAbs, name);
      const rel = posix.normalize(relative(rootReal, fullPath).replaceAll("\\", "/"));
      if (rel === "" || rel === "." || rel.startsWith("..")) {
        continue;
      }

      if (entry.isSymbolicLink()) {
        // Skip symlinks that escape rootReal or point to directories to prevent cycles
        try {
          const targetReal = realpathSync(fullPath);
          const relTarget = relative(rootReal, targetReal).replaceAll("\\", "/");
          if (relTarget === "" || relTarget.startsWith("..") || isAbsolute(relTarget)) {
            continue;
          }
          const st = statSync(targetReal);
          if (st.isFile() && !holdsSecrets(rel)) {
            results.push(rel);
          }
        } catch {
          // broken symlink
        }
        continue;
      }

      if (entry.isDirectory()) {
        if (SEARCH_SKIPPED.has(name) || EXTRA_SKIPPED_DIRS.has(name) || holdsSecrets(`${rel}/x`)) {
          continue;
        }
        await visitDir(fullPath);
        continue;
      }

      if (entry.isFile()) {
        if (!holdsSecrets(rel)) {
          results.push(rel);
        }
      }
    }
  }

  await visitDir(rootReal);
  results.sort();
  return results;
}
