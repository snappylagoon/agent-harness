import type { AiMessage } from "@agent-harness/core/Messages";
import type { Visibility } from "../Access";
import type { TurnEdgeKind } from "../records";

/**
 * What a scan of session history reads: a tenant's turn edges or turn summaries, newest turn first, at most `limit`.
 *
 * `visible` is joined to the session in the query (tenant, owner ids, labels), never applied after reading, and its `tenant`
 * is given (the host's): a scan with none is refused. A turn of a session the visibility does not reach is not found.
 */
export type HistoryScan = {
  readonly visible: Visibility;
  /** Only sessions of these types; null: every type. */
  readonly sessionTypes: readonly string[] | null;
  /** Only sessions whose labels hold each key with one of its values (all keys must); null: no filter. */
  readonly labels: Readonly<Record<string, readonly string[]>> | null;
  /** Only turns started at or after, and before: the time range. */
  readonly since: Date | null;
  readonly until: Date | null;
  /** `active`: the turns of the session's active timeline (and its summaries); `all`: every turn the session holds. */
  readonly timeline: "active" | "all";
  /** Edges only: one end of a turn; null: both. */
  readonly edge: TurnEdgeKind | null;
  /**
   * Sessions left out, in the SQL like every other filter: rows of these sessions never count against `limit`, so a caller that
   * excludes its own (newest) session still gets `limit` rows of the others. null or left out: none.
   */
  readonly excludeSessionIds?: readonly string[] | null;
  /** The most rows read: a search reads rows, it does not index them. */
  readonly limit: number;
};

/** What of a `HistoryScan` says which turns are candidates (everything but the caller's visibility and the bound). */
export type HistoryCandidates = Omit<HistoryScan, "visible" | "limit">;

/** A turn edge with where it is and the message it points at, read as a document so its text is found in process. */
export type HistoryEdgeRow = {
  readonly sessionId: string;
  readonly turnId: string;
  /** The turn's place in its session (its depth, from 1). */
  readonly position: number;
  readonly edge: TurnEdgeKind;
  readonly role: string;
  readonly messageId: string;
  /** The message document (the only copy of the content); null when it is gone. */
  readonly message: AiMessage | null;
  /** When the turn started. */
  readonly at: Date | null;
};

export type HistorySummaryRow = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly position: number;
  readonly summaryId: string;
  readonly timelineId: string;
  readonly content: string;
  readonly at: Date | null;
};

/** A text unit of an extracted file with its file's name and where it is: what a search of file units reads. */
export type HistoryFileUnitRow = {
  readonly sessionId: string;
  readonly fileId: string;
  readonly fileName: string;
  /** The unit's id: the owner id of its vectors. */
  readonly unitId: string;
  readonly unitIndex: number;
  readonly kind: string;
  /** `page 12`, `slide 3: Title`. */
  readonly label: string;
  readonly text: string;
  /** When the file was attached. */
  readonly at: Date | null;
};

/**
 * `ISessionSearchRepository` (`uow.search`): the scans a search of session history reads from. Each joins the session and
 * applies the caller's `Visibility` in the SQL, so what the caller may not view is never read and a guessed id finds nothing.
 * The vectors a semantic search compares come from `uow.vectors.scan`, which joins visibility the same way.
 */
export interface ISessionSearchRepository {
  /** The turn edges the scan reaches, newest turn first, `first` before `last` within a turn, with their messages. */
  edges(tenant: string, scan: HistoryScan): Promise<readonly HistoryEdgeRow[]>;

  /** The turn summaries the scan reaches (`edge` does not apply), newest turn first. */
  summaries(tenant: string, scan: HistoryScan): Promise<readonly HistorySummaryRow[]>;

  /**
   * The text units of the live files the scan reaches (`edge` and `timeline` do not apply; the time is when the file was attached),
   * newest file first, a file's units in order, joined to the session under the caller's visibility like the others.
   */
  fileUnits(tenant: string, scan: HistoryScan): Promise<readonly HistoryFileUnitRow[]>;
}
