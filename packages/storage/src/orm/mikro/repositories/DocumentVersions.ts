/** `MikroDocumentVersionRepository`: `IDocumentVersionRepository` over MikroORM. One row per (kind, key, version); no tenant. */

import type { DocumentKind } from "@agent-harness/core";
import { AUTOMATION_DOCUMENT_KIND } from "@agent-harness/protocol";
import type {
  DocumentKeySummary,
  DocumentVersion,
  DocumentVersionSummary,
  IDocumentVersionRepository,
  VersionPrunePolicy,
  VersionPruneResult,
} from "@agent-harness/sessions";
import { DocumentBlobEntity, DocumentVersionEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { select } from "./Support";

const DEFAULT_ATTEMPTS = 5;

/** Every column but `content`: a list or a key query never reads the documents. */
const SUMMARY_COLUMNS = `id, kind, "key", version, content_hash, parent_version, restored_from, renamed_from, redacted, purged, author, source, note, created_at`;

type SummaryRow = {
  id: string;
  kind: string;
  key: string;
  version: number | string;
  content_hash: string;
  parent_version: number | string | null;
  restored_from: number | string | null;
  renamed_from: string | null;
  redacted: unknown;
  purged: unknown;
  author: string | null;
  source: string;
  note: string | null;
  created_at: number | string | null;
};

const flagOf = (value: unknown): boolean => value === true || Number(value) === 1;
const numberOrNull = (value: number | string | null): number | null => (value === null ? null : Number(value));

function summaryOf(row: SummaryRow): DocumentVersionSummary {
  return {
    id: row.id,
    kind: row.kind as DocumentKind,
    key: row.key,
    version: Number(row.version),
    contentHash: row.content_hash,
    parentVersion: numberOrNull(row.parent_version),
    restoredFrom: numberOrNull(row.restored_from),
    renamedFrom: row.renamed_from,
    redacted: flagOf(row.redacted),
    purged: flagOf(row.purged),
    author: row.author,
    source: row.source as DocumentVersion["source"],
    note: row.note,
    createdAt: row.created_at === null ? null : new Date(Number(row.created_at)),
  };
}

/** Every string (value or key) inside a JSON value. */
function collectStrings(value: unknown, into: Set<string>): void {
  if (typeof value === "string") {
    into.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, into);
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      into.add(key);
      collectStrings(item, into);
    }
  }
}

export class MikroDocumentVersionRepository implements IDocumentVersionRepository {
  constructor(private readonly unit: MikroUnit) {}

  async append(v: DocumentVersion, blobs: Readonly<Record<string, string>> = {}, options: { readonly maxAttempts?: number } = {}): Promise<DocumentVersion | null> {
    for (const [hash, blobText] of Object.entries(blobs)) {
      await this.putBlob(hash, blobText);
    }
    const attempts = options.maxAttempts ?? DEFAULT_ATTEMPTS;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const latest = await this.latest(v.kind, v.key);
      if (latest !== null && latest.contentHash === v.contentHash) {
        return null;
      }
      const row: DocumentVersion = { ...v, version: (latest?.version ?? 0) + 1, parentVersion: latest?.version ?? null, createdAt: v.createdAt ?? this.unit.now() };
      // a lost race for the number inserts nothing (no error, so a PostgreSQL transaction stays usable): the winner's row is there when it is read back
      await this.unit.use(async (em) => {
        await em.createQueryBuilder(DocumentVersionEntity).insert(row as never).onConflict(["kind", "key", "version"]).ignore().execute();
      });
      const stored = await this.get(v.kind, v.key, row.version);
      if (stored?.id === row.id) {
        return stored;
      }
    }
    throw new Error(`document_versions: ${v.kind} ${v.key}: no free version number after ${attempts} attempts`);
  }

  async latest(kind: DocumentKind, key: string): Promise<DocumentVersion | null> {
    const rows = await this.unit.rows<DocumentVersion>(DocumentVersionEntity, { kind, key }, { orderBy: { version: "desc" }, limit: 1 });
    return rows[0] ?? null;
  }

  async get(kind: DocumentKind, key: string, version: number): Promise<DocumentVersion | null> {
    return await this.unit.one<DocumentVersion>(DocumentVersionEntity, { kind, key, version });
  }

  async list(kind: DocumentKind, key: string, options: { readonly limit: number; readonly cursor?: number }): Promise<readonly DocumentVersionSummary[]> {
    const before = options.cursor === undefined ? "" : " and version < ?";
    const params = [kind, key, ...(options.cursor === undefined ? [] : [options.cursor]), options.limit];
    const rows = await select<SummaryRow>(this.unit, `select ${SUMMARY_COLUMNS} from document_versions where kind = ? and "key" = ?${before} order by version desc limit ?`, params);
    return rows.map(summaryOf);
  }

  async keys(kind: DocumentKind, options: { readonly prefix?: string; readonly limit: number; readonly cursor?: string }): Promise<readonly DocumentKeySummary[]> {
    const prefix = options.prefix ?? "";
    const prefixSql = prefix === "" ? "" : ` and substr("key", 1, ?) = ?`;
    const prefixParams = prefix === "" ? [] : [prefix.length, prefix];
    const after = options.cursor === undefined ? "" : ` and v."key" > ?`;
    const rows = await select<{ key: string; version: number | string; created_at: number | string; deleted: unknown }>(
      this.unit,
      `select v."key" as "key", v.version as version, v.created_at as created_at, (v.content is null) as deleted from document_versions v ` +
        `join (select "key", max(version) as latest from document_versions where kind = ?${prefixSql} group by "key") m on m."key" = v."key" and m.latest = v.version ` +
        `where v.kind = ?${after} order by v."key" limit ?`,
      [kind, ...prefixParams, kind, ...(options.cursor === undefined ? [] : [options.cursor]), options.limit],
    );
    return rows.map((row) => ({ key: row.key, latestVersion: Number(row.version), deleted: flagOf(row.deleted), updatedAt: new Date(Number(row.created_at)) }));
  }

  async purgeContent(kind: DocumentKind, key: string, version: number): Promise<boolean> {
    const latest = await this.latest(kind, key);
    if (latest === null || latest.version === version) {
      return false;
    }
    return (await this.unit.update(DocumentVersionEntity, { kind, key, version }, { content: null, purged: true })) > 0;
  }

  async prune(policy: VersionPrunePolicy): Promise<VersionPruneResult> {
    const now = policy.now.getTime();
    const scope =
      policy.kind !== undefined && policy.key !== undefined
        ? [{ kind: policy.kind, key: policy.key }]
        : (await select<{ kind: string; key: string }>(this.unit, `select distinct kind, "key" from document_versions`)).map((row) => ({ kind: row.kind as DocumentKind, key: row.key }));
    let versions = 0;
    for (const { kind, key } of scope) {
      // Session source history is retained by its feature, including deleted scripts and future pinned runs.
      if (kind === AUTOMATION_DOCUMENT_KIND) continue;
      const rows = await select<{ version: number | string; restored_from: number | string | null; created_at: number | string; tomb: unknown }>(
        this.unit,
        `select version, restored_from, created_at, (content is null) as tomb from document_versions where kind = ? and "key" = ? order by version desc`,
        [kind, key],
      );
      const newest = rows[0];
      if (newest === undefined) {
        continue;
      }
      if (flagOf(newest.tomb) && now - Number(newest.created_at) > policy.maxAgeMs) {
        versions += await this.unit.delete(DocumentVersionEntity, { kind, key });
        continue;
      }
      const kept = new Set<number>(rows.filter((row, index) => index < policy.keep || now - Number(row.created_at) <= policy.maxAgeMs).map((row) => Number(row.version)));
      kept.add(Number(newest.version));
      // a restore's source stays as long as the restore does, and that source's own source after it
      for (let grew = true; grew; ) {
        grew = false;
        for (const row of rows) {
          const from = numberOrNull(row.restored_from);
          if (from !== null && kept.has(Number(row.version)) && !kept.has(from)) {
            kept.add(from);
            grew = true;
          }
        }
      }
      const drop = rows.map((row) => Number(row.version)).filter((version) => !kept.has(version));
      if (drop.length > 0) {
        versions += await this.unit.delete(DocumentVersionEntity, { kind, key, version: { $in: drop } });
      }
    }
    return { versions, blobs: await this.dropOrphanBlobs() };
  }

  private async dropOrphanBlobs(): Promise<number> {
    const hashes = (await select<{ hash: string }>(this.unit, `select hash from document_blobs`)).map((row) => row.hash);
    if (hashes.length === 0) {
      return 0;
    }
    const used = new Set<string>();
    for (const row of await select<{ content: unknown }>(this.unit, `select content from document_versions where content is not null`)) {
      collectStrings(typeof row.content === "string" ? JSON.parse(row.content) : row.content, used);
    }
    const orphans = hashes.filter((hash) => !used.has(hash));
    return orphans.length === 0 ? 0 : await this.unit.delete(DocumentBlobEntity, { hash: { $in: orphans } });
  }

  async putBlob(hash: string, text: string): Promise<void> {
    const blob = { hash, text, createdAt: this.unit.now() };
    await this.unit.use(async (em) => {
      await em.createQueryBuilder(DocumentBlobEntity).insert(blob as never).onConflict(["hash"]).ignore().execute();
    });
  }

  async getBlobs(hashes: readonly string[]): Promise<Readonly<Record<string, string>>> {
    if (hashes.length === 0) {
      return {};
    }
    const rows = await this.unit.rows<{ hash: string; text: string }>(DocumentBlobEntity, { hash: { $in: [...hashes] } });
    return Object.fromEntries(rows.map((row) => [row.hash, row.text]));
  }
}
