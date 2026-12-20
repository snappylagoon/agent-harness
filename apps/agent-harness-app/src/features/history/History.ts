import { isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient, ConfigDocumentKind, VersionDiff, VersionSource } from "@agent-harness/client-sdk";


export const SETTINGS_HISTORY = { session: "session_settings", type: "type_settings" } as const;

export type HistoryRow = {
  readonly version: number;
  readonly source: VersionSource | null;
  readonly author: string | null;
  readonly createdAt: string | null;
  readonly note: string | null;
  readonly restoredFrom: number | null;
  readonly redacted: boolean;
  readonly purged: boolean;
};

export type VersionRef = number | "latest";

export type HistoryRestore = { readonly restoredFrom: number; readonly version: number; readonly changed: boolean };

export type HistorySource = {
  readonly kind: string;
  readonly key: string;
  list(): Promise<readonly HistoryRow[]>;
  diff(from: VersionRef, to: VersionRef): Promise<VersionDiff>;
  restore(version: number, expectedVersion: number, note: string | undefined): Promise<HistoryRestore>;
};

const numberOf = (ref: VersionRef): number | undefined => (ref === "latest" ? undefined : ref);

export function documentSource(client: AgentClient, kind: ConfigDocumentKind, key: string): HistorySource {
  return {
    kind,
    key,
    list: async () =>
      (await client.versions.list({ kind, key, limit: 200 })).items.map((one) => ({
        version: one.version,
        source: one.source,
        author: one.author,
        createdAt: one.createdAt,
        note: one.note,
        restoredFrom: one.restoredFrom,
        redacted: one.redacted,
        purged: one.purged,
      })),
    diff: (from, to) => client.versions.diff({ kind, key, from: String(from), to: String(to) }),
    restore: async (version, expectedVersion, note) => {
      const done = await client.versions.restore({ kind, key, version: String(version), expectedVersion, ...(note === undefined ? {} : { note }) });
      return { restoredFrom: done.restoredFrom, version: done.version.version, changed: done.changed };
    },
  };
}

type Layer = { readonly version: number; readonly createdAt: string | null; readonly createdBy: string | null };

const layerRow = (layer: Layer): HistoryRow => ({ version: layer.version, source: null, author: layer.createdBy, createdAt: layer.createdAt, note: null, restoredFrom: null, redacted: false, purged: false });

export function sessionSettingsSource(client: AgentClient, sessionId: string): HistorySource {
  return {
    kind: SETTINGS_HISTORY.session,
    key: sessionId,
    list: async () => (await client.sessions.settings.versions({ sessionId })).items.map(layerRow),
    diff: (from, to) => client.sessions.settings.diff({ sessionId, from: numberOf(from), to: numberOf(to) } as never),
    restore: async (version, expectedVersion) => {
      const done = await client.sessions.settings.restore({ sessionId, version, expectedVersion });
      return { restoredFrom: version, version: done.settings.version, changed: done.changed };
    },
  };
}

export function typeSettingsSource(client: AgentClient, code: string): HistorySource {
  return {
    kind: SETTINGS_HISTORY.type,
    key: code,
    list: async () => (await client.sessionTypes.settings.versions({ code })).items.map(layerRow),
    diff: (from, to) => client.sessionTypes.settings.diff({ code, from: numberOf(from), to: numberOf(to) } as never),
    restore: async (version, expectedVersion) => {
      const done = await client.sessionTypes.settings.restore({ code, version, expectedVersion });
      return { restoredFrom: version, version: done.settings.version, changed: done.changed };
    },
  };
}

export const latestOf = (rows: readonly HistoryRow[]): number => rows.reduce((top, row) => Math.max(top, row.version), 0);

export function toggleSelection(selected: readonly number[], version: number): number[] {
  if (selected.includes(version)) {
    return selected.filter((one) => one !== version);
  }
  return selected.length >= 2 ? [selected[1]!, version] : [...selected, version];
}

export function comparisonOf(selected: readonly number[]): { from: VersionRef; to: VersionRef } | null {
  if (selected.length === 0) {
    return null;
  }
  if (selected.length === 1) {
    return { from: selected[0]!, to: "latest" };
  }
  const [older, newer] = [...selected].sort((a, b) => a - b);
  return { from: older!, to: newer! };
}

export function restoreBlock(row: HistoryRow, latest: number, extra?: string | null): string | null {
  if (extra !== undefined && extra !== null) {
    return extra;
  }
  if (row.purged) {
    return "The content of this version was purged";
  }
  if (row.redacted) {
    return "This version holds a redacted value and cannot be restored";
  }
  return row.version === latest ? "This is already the current version" : null;
}

export const refusalOf = (error: unknown): string => (isAgentError(error) ? `${error.message} (${error.code})` : error instanceof Error ? error.message : String(error));

export function valueText(value: unknown, limit = 400): string {
  const text = value === undefined ? "" : typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

export type DiffMark = "same" | "removed" | "added";
export type HunkLine = { readonly mark: DiffMark; readonly text: string };

export const hunkLine = (line: string): HunkLine => ({ mark: line.startsWith("-") ? "removed" : line.startsWith("+") ? "added" : "same", text: line.slice(1) });

export function sideBySide(lines: readonly string[]): { left: HunkLine | null; right: HunkLine | null }[] {
  const rows: { left: HunkLine | null; right: HunkLine | null }[] = [];
  let removed: HunkLine[] = [];
  let added: HunkLine[] = [];
  const flush = (): void => {
    for (let at = 0; at < Math.max(removed.length, added.length); at += 1) {
      rows.push({ left: removed[at] ?? null, right: added[at] ?? null });
    }
    removed = [];
    added = [];
  };
  for (const raw of lines) {
    const line = hunkLine(raw);
    if (line.mark === "removed") {
      removed.push(line);
    } else if (line.mark === "added") {
      added.push(line);
    } else {
      flush();
      rows.push({ left: line, right: line });
    }
  }
  flush();
  return rows;
}
