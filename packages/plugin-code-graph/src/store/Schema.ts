import type { Database } from "bun:sqlite";

export const CODE_GRAPH_SCHEMA_VERSION = 1;

export function applyCodeGraphPragmas(db: Database, readonlyMode: boolean): void {
  if (!readonlyMode) {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
  }
  db.exec("PRAGMA cache_size = -16000");
  db.exec("PRAGMA temp_store = MEMORY");
  db.exec("PRAGMA foreign_keys = ON");
}

const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS file_blobs (
    content_sha256 TEXT PRIMARY KEY,
    extractor_version TEXT NOT NULL,
    language TEXT NOT NULL,
    line_count INTEGER NOT NULL,
    byte_size INTEGER NOT NULL,
    surface_sha TEXT NOT NULL,
    ref_bloom_hex TEXT NOT NULL,
    parse_status TEXT NOT NULL,
    extracted_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS checkouts (
    checkout_id TEXT PRIMARY KEY,
    root_path TEXT NOT NULL,
    common_git_dir TEXT,
    head_sha TEXT,
    indexed_at INTEGER NOT NULL,
    file_count INTEGER NOT NULL,
    node_count INTEGER NOT NULL,
    edge_count INTEGER NOT NULL,
    missed_count INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS checkout_files (
    checkout_id TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    language TEXT NOT NULL,
    is_generated INTEGER NOT NULL,
    is_test INTEGER NOT NULL,
    PRIMARY KEY (checkout_id, rel_path)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_checkout_files_sha ON checkout_files(content_sha256)`,
  `CREATE TABLE IF NOT EXISTS symbol_nodes (
    checkout_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    name_lower TEXT NOT NULL,
    qualified_name TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    language TEXT NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    signature TEXT NOT NULL,
    docstring TEXT,
    return_type TEXT,
    is_exported INTEGER NOT NULL,
    PRIMARY KEY (checkout_id, node_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_symbol_nodes_name_lower ON symbol_nodes(checkout_id, name_lower)`,
  `CREATE INDEX IF NOT EXISTS idx_symbol_nodes_path_line ON symbol_nodes(checkout_id, rel_path, start_line)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS symbol_fts USING fts5(
    checkout_id UNINDEXED,
    node_id UNINDEXED,
    name,
    name_tokens,
    qualified_name,
    signature,
    docstring,
    rel_path,
    tokenize='unicode61'
  )`,
  `CREATE TABLE IF NOT EXISTS name_segments (
    checkout_id TEXT NOT NULL,
    segment TEXT NOT NULL,
    name_lower TEXT NOT NULL,
    PRIMARY KEY (checkout_id, segment, name_lower)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS symbol_edges (
    checkout_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    provenance TEXT NOT NULL,
    confidence REAL NOT NULL,
    call_line INTEGER NOT NULL,
    PRIMARY KEY (checkout_id, source_id, target_id, kind, call_line)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_symbol_edges_target ON symbol_edges(checkout_id, target_id, kind)`,
  `CREATE TABLE IF NOT EXISTS unresolved_refs (
    checkout_id TEXT NOT NULL,
    from_node_id TEXT NOT NULL,
    ref_name TEXT NOT NULL,
    ref_kind TEXT NOT NULL,
    receiver_hint TEXT,
    name_tail TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    call_line INTEGER NOT NULL,
    PRIMARY KEY (checkout_id, from_node_id, ref_name, call_line)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_unresolved_refs_tail ON unresolved_refs(checkout_id, name_tail)`,
  `CREATE TABLE IF NOT EXISTS missed_files (
    checkout_id TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    reason TEXT NOT NULL,
    detail TEXT,
    PRIMARY KEY (checkout_id, rel_path)
  )`,
];

export function ensureCodeGraphSchema(db: Database): void {
  const existing = db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    .get();
  if (existing !== null) {
    const versionRow = db
      .query<{ value: string }, [string]>("SELECT value FROM schema_meta WHERE key = ?")
      .get("schema_version");
    if (versionRow !== null && Number(versionRow.value) !== CODE_GRAPH_SCHEMA_VERSION) {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const table of [
          "missed_files",
          "unresolved_refs",
          "symbol_edges",
          "name_segments",
          "symbol_fts",
          "symbol_nodes",
          "checkout_files",
          "checkouts",
          "file_blobs",
          "schema_meta",
        ]) {
          db.exec(`DROP TABLE IF EXISTS ${table}`);
        }
        db.exec("COMMIT");
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    }
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const sql of SCHEMA_STATEMENTS) {
      db.exec(sql);
    }
    db.run(
      "INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ["schema_version", String(CODE_GRAPH_SCHEMA_VERSION)],
    );
    db.run(
      "INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?, ?)",
      ["created_at", String(Date.now())],
    );
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}
