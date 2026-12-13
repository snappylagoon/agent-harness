import { isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient, ConfigDocumentKind, VersionDiff, VersionSource } from "@agent-harness/client-sdk";

// The shared part of the version history UI (docs/APP.md, "Version history"): one row shape and one `HistorySource` adapter, so the same list, compare and
// restore components serve the file-backed kinds (`versions.*`) and the settings kinds (`sessions.settings.*`, `session_types.settings.*`). The adapter
// knows the wire; the components never do. No diff is computed here: the compare shows what the host answered.

/** The query-key kinds of the two settings histories (the file-backed ones use their `DocumentKind`). */
export const SETTINGS_HISTORY = { session: "session_settings", type: "type_settings" } as const;

/** One version in the list, whatever it is a version of. Settings versions know no source, note or flags. */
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

/** A side of a compare: a version number, or the newest one. */
export type VersionRef = number | "latest";

export type HistoryRestore = { readonly restoredFrom: number; readonly version: number; readonly changed: boolean };

export type HistorySource = {
  /** The first part of the query keys (`keys.versions.list(kind, key)`). */
  readonly kind: string;
  readonly key: string;
  /** The versions, newest first. */
  list(): Promise<readonly HistoryRow[]>;
  diff(from: VersionRef, to: VersionRef): Promise<VersionDiff>;
  /** Writes an old version back as a new one; `expectedVersion` is the newest version the caller saw. */
  restore(version: number, expectedVersion: number, note: string | undefined): Promise<HistoryRestore>;
};

const numberOf = (ref: VersionRef): number | undefined => (ref === "latest" ? undefined : ref);

/** The history of one file-backed document: an agent, a prompt, a skill or an MCP server. */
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

/** The history of one session's own settings layer. */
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

/** The history of one session type's settings. */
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

/** The newest version a list shows (what a restore passes as `expectedVersion`); 0 for an empty list. */
export const latestOf = (rows: readonly HistoryRow[]): number => rows.reduce((top, row) => Math.max(top, row.version), 0);

/** A click on a version: toggles it, and keeps at most two (a third pick drops the older pick). */
export function toggleSelection(selected: readonly number[], version: number): number[] {
  if (selected.includes(version)) {
    return selected.filter((one) => one !== version);
  }
  return selected.length >= 2 ? [selected[1]!, version] : [...selected, version];
}

/** What the selection compares: one version against the newest, two against each other (older first); null when nothing is picked. */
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

/** Why a version cannot be restored, or null. `extra` is the host's own reason (an MCP server with a redacted or stdio spec). */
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

/** The refusal of the host as one line: its message and its code. */
export const refusalOf = (error: unknown): string => (isAgentError(error) ? `${error.message} (${error.code})` : error instanceof Error ? error.message : String(error));

/** A value of a document as text: a string as is, anything else as JSON, cut when long. */
export function valueText(value: unknown, limit = 400): string {
  const text = value === undefined ? "" : typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  return text.length > limit ? `${text.slice(0, limit)}...` : text;
}

export type DiffMark = "same" | "removed" | "added";
export type HunkLine = { readonly mark: DiffMark; readonly text: string };

/** A hunk line: its first character is " ", "-" or "+" and the rest is the text. */
export const hunkLine = (line: string): HunkLine => ({ mark: line.startsWith("-") ? "removed" : line.startsWith("+") ? "added" : "same", text: line.slice(1) });

/** A hunk as rows of two sides: runs of removed and added lines are paired, the shorter side is padded with null. */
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
