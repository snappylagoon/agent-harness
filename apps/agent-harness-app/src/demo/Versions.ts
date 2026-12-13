import { DOCUMENT_KINDS, WireErrorCode, diffDocuments } from "@agent-harness/client-sdk";
import type { DocumentKind, VersionSource } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoContext } from "./Context";

// The version history of the demo world (docs/PROTOCOL.md, "Version history"): one list of versions per (kind, key), kept in memory. The demo's agents,
// prompts and MCP servers record into it when they are saved, reset or removed, and `versions.*` read it. A restore appends a new version (as the host
// does) but does not rewrite the demo's own file: the demo has no write path to call back.

type Json = Record<string, unknown>;

type Stored = {
  readonly version: number;
  readonly content: Json | null;
  readonly contentHash: string;
  readonly parentVersion: number | null;
  readonly restoredFrom: number | null;
  readonly source: VersionSource;
  readonly note: string | null;
  readonly createdAt: string;
};

export type DemoVersions = {
  readonly script: Script;
  /** Record a version (null content: a tombstone); the version of the latest when the content did not change. */
  record(kind: DocumentKind, key: string, content: Json | null, source?: VersionSource, note?: string | null): number;
  /** The newest version of a key, or null when it has none. */
  latest(kind: DocumentKind, key: string): number | null;
};

export const hashOf = (content: Json | null): string => {
  const source = JSON.stringify(content);
  let hash = 0x811c9dc5;
  for (let at = 0; at < source.length; at += 1) {
    hash = Math.imul(hash ^ source.charCodeAt(at), 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").repeat(2).slice(0, 12);
};

export function createVersions(context: DemoContext): DemoVersions {
  const history = new Map<string, Stored[]>();
  const slot = (kind: DocumentKind, key: string): string => `${kind}\u0000${key}`;
  const of = (kind: DocumentKind, key: string): Stored[] => history.get(slot(kind, key)) ?? [];
  const operatorOnly = (): void => {
    if (!context.operator) {
      throw fail(WireErrorCode.ForbiddenScope, "This needs the config:admin scope");
    }
  };
  const kindOf = (value: unknown): DocumentKind => {
    if (!(DOCUMENT_KINDS as readonly unknown[]).includes(value)) {
      throw fail("version_kind_unsupported", `no history is kept for '${String(value)}'`);
    }
    return value as DocumentKind;
  };

  const record = (kind: DocumentKind, key: string, content: Json | null, source: VersionSource = "app", note: string | null = null, restoredFrom: number | null = null): number => {
    const rows = of(kind, key);
    const last = rows[rows.length - 1];
    const contentHash = hashOf(content);
    if (last !== undefined && last.contentHash === contentHash) {
      return last.version;
    }
    const version = (last?.version ?? 0) + 1;
    history.set(slot(kind, key), [...rows, { version, content, contentHash, parentVersion: last?.version ?? null, restoredFrom, source, note, createdAt: context.now() }]);
    return version;
  };

  const summaryOf = (kind: DocumentKind, key: string, row: Stored): Json => ({
    kind,
    key,
    version: row.version,
    contentHash: row.contentHash,
    parentVersion: row.parentVersion,
    restoredFrom: row.restoredFrom,
    renamedFrom: null,
    author: "demo-user",
    source: row.source,
    note: row.note,
    redacted: false,
    purged: false,
    createdAt: row.createdAt,
  });

  const pick = (kind: DocumentKind, key: string, ref: unknown): Stored => {
    const rows = of(kind, key);
    const wanted = ref === "latest" ? rows[rows.length - 1]?.version : Number(ref);
    const found = rows.find((row) => row.version === wanted);
    if (found === undefined) {
      throw fail("version_not_found", `${key} has no version ${String(ref)}`);
    }
    return found;
  };

  /** A side of a diff: a version, or the shipped text of a prompt (`builtin`, here an empty document). */
  const sideOf = (kind: DocumentKind, key: string, ref: unknown): { label: number | "builtin"; content: Json | null } => {
    if (ref === "builtin") {
      return { label: "builtin", content: null };
    }
    const row = pick(kind, key, ref);
    return { label: row.version, content: row.content };
  };

  const script: Script = {
    "versions.keys": (params) => {
      operatorOnly();
      const { kind, prefix } = params as { kind: unknown; prefix?: string };
      const wanted = kindOf(kind);
      const items = [...history.entries()]
        .filter(([slotKey]) => slotKey.startsWith(`${wanted}\u0000`))
        .map(([slotKey, rows]) => ({ key: slotKey.slice(wanted.length + 1), latestVersion: rows[rows.length - 1]!.version, deleted: rows[rows.length - 1]!.content === null, updatedAt: rows[rows.length - 1]!.createdAt }))
        .filter((item) => prefix === undefined || item.key.startsWith(prefix));
      return { items, nextCursor: null };
    },
    "versions.list": (params) => {
      operatorOnly();
      const { kind, key } = params as { kind: unknown; key: string };
      const wanted = kindOf(kind);
      return { items: [...of(wanted, key)].reverse().map((row) => summaryOf(wanted, key, row)), nextCursor: null };
    },
    "versions.get": (params) => {
      operatorOnly();
      const { kind, key, version } = params as { kind: unknown; key: string; version: string };
      const wanted = kindOf(kind);
      const row = pick(wanted, key, version);
      return { ...summaryOf(wanted, key, row), content: row.content };
    },
    "versions.diff": (params) => {
      operatorOnly();
      const { kind, key, from, to } = params as { kind: unknown; key: string; from?: string; to?: string };
      const wanted = kindOf(kind);
      const after = sideOf(wanted, key, to ?? "latest");
      const before = sideOf(wanted, key, from ?? (typeof after.label === "number" ? after.label - 1 : "latest"));
      const diff = diffDocuments(before.content, after.content);
      return {
        from: before.label,
        to: after.label,
        identical: diff.identical,
        changes: diff.changes,
        text: diff.text.map((entry) => ({ path: entry.path, hunks: entry.hunks.map((hunk) => ({ oldStart: hunk.old_start, oldLines: hunk.old_lines, newStart: hunk.new_start, newLines: hunk.new_lines, lines: hunk.lines })) })),
      };
    },
    "versions.restore": (params) => {
      operatorOnly();
      const { kind, key, version, expectedVersion, note } = params as { kind: unknown; key: string; version: string; expectedVersion?: number; note?: string };
      const wanted = kindOf(kind);
      const old = pick(wanted, key, version);
      const rows = of(wanted, key);
      const latest = rows[rows.length - 1]!;
      if (expectedVersion !== undefined && expectedVersion !== latest.version) {
        throw fail("version_conflict", `${key} is at version ${latest.version}, not ${expectedVersion}`);
      }
      const changed = old.contentHash !== latest.contentHash;
      const made = changed ? record(wanted, key, old.content, "restore", note ?? null, old.version) : latest.version;
      return { restoredFrom: old.version, version: summaryOf(wanted, key, pick(wanted, key, made)), changed };
    },
    "versions.purge": (params) => {
      operatorOnly();
      const { kind, key, version } = params as { kind: unknown; key: string; version: string };
      const wanted = kindOf(kind);
      const row = pick(wanted, key, version);
      const rows = of(wanted, key);
      if (row.version === rows[rows.length - 1]!.version) {
        throw fail("invalid_input", "the latest version cannot be purged");
      }
      history.set(slot(wanted, key), rows.map((one) => (one === row ? { ...one, content: null } : one)));
      return { purged: true };
    },
  };

  return {
    script,
    record: (kind, key, content, source, note) => record(kind, key, content, source, note ?? null),
    latest: (kind, key) => {
      const rows = of(kind, key);
      return rows.length === 0 ? null : rows[rows.length - 1]!.version;
    },
  };
}
