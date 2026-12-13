/**
 * `searchSessionHistory`: a search of what was said in sessions, across them: the first and last message of each turn (its
 * edges), the turn's summary, and the text units (pages, slides, sheets) of the files attached to sessions.
 *
 * - **Sources**: `turn_edges`, `turn_summaries` and `file_units`, all three by default. An edge is a pointer to a message: its text is
 *   read in process from that message document (text parts only), so no copy of it exists to go stale or to redact twice. A
 *   summary's text is its `content`. A file unit is a row of `session_file_units` (docs/FILES.md, "Ingestion"): a hit names the file and
 *   the unit (`file_id`, `unit_index`, the file's name, the unit's label) and its snippet starts with them ("report.pdf, page 12: ...").
 *   A file unit goes through the same session visibility join, tenant bound, filters (session type, labels, time = when the file was
 *   attached, exclusions) and bound as the others; `edge` and `timeline` do not apply to it.
 * - **Filters**: `edge` (first or last), session type, labels, a time range (when the turn started), and `timeline`:
 *   `active` (the default: the turns, and the summaries, of each session's active timeline) or `all`.
 * - **Modes** (`search/Modes.ts`): `hybrid`, `semantic`, `keyword`, `grep`, `glob`. A mode the host does not offer is refused
 *   (`mode_unavailable`), naming the ones it does; a model that cannot embed the query (down, no client) costs the semantic
 *   channel and never the search: the words answer and `semantic` is false.
 * - **Reading is bounded**: the newest `SCAN_BOUND` candidates are read, newest first, and ranked, grepped or globbed in code.
 *   `truncated` and `bound` say when something was left unread.
 * - **Tenant and access**: the tenant is the host's, never the input's. The caller is asked `SessionAction.SearchHistory`; each
 *   scan (`uow.search`, and the vector scan) joins the sessions and applies the caller's `Visibility` in the SQL, so what the
 *   caller may not view is never read, and hidden means not found: a guessed id finds nothing.
 */

import { z } from "zod";

import type { AiCaller } from "@agent-harness/core/Caller";
import { aiMessageText } from "@agent-harness/core/Messages";
import { allowed, SessionAction, visibilityNothing } from "../Access";
import { SessionForbidden, SessionRefused } from "../Errors";
import type { MemoryEmbedding } from "../MemoryQuery";
import { edgeOwnerId, TurnEdgeKind, VectorOwnerKind } from "../records";
import type { HistoryScan } from "../repositories/Search";
import { edgePath, fileUnitPath, globRegExp, summaryPath } from "../search/Glob";
import { compileGrep, DEFAULT_SCAN_BUDGET, grepScan } from "../search/Grep";
import type { ScanBudget, SearchBound } from "../search/Grep";
import { checkedSearchMode, SearchMode } from "../search/Modes";
import { rankChannels, SCAN_BOUND } from "../search/Rank";
import { snippetAround, snippetOfTerms } from "../search/Snippet";
import { queryTerms } from "../search/Terms";
import { queryVector } from "./SessionMemory";
import type { SessionEnv } from "./Support";

export const HistorySource = {
  TurnEdges: "turn_edges",
  TurnSummaries: "turn_summaries",
  FileUnits: "file_units",
} as const;
export type HistorySource = (typeof HistorySource)[keyof typeof HistorySource];

export const DEFAULT_HISTORY_LIMIT = 20;
export const MAX_HISTORY_LIMIT = 100;

export type SearchSessionHistoryInput = {
  /** The host's: its connection's; never a query's. */
  readonly tenant: string;
  readonly caller: AiCaller;
  /** Default: `hybrid` with an embedding model, `keyword` without. */
  readonly mode?: string | null;
  /** `hybrid`, `semantic` and `keyword`: what to look for. */
  readonly query?: string | null;
  /** `grep`: a regular expression, at most 200 characters. */
  readonly pattern?: string | null;
  /** `glob`: a glob over `sessions/<session_id>/turns/<position>/first|last|summary`. */
  readonly glob?: string | null;
  /** Default: all three. */
  readonly sources?: readonly HistorySource[] | null;
  /** Edges only. */
  readonly edge?: TurnEdgeKind | null;
  readonly sessionTypes?: readonly string[] | null;
  /** Each key must hold one of its values. */
  readonly labels?: Readonly<Record<string, readonly string[]>> | null;
  /** When the turn started: at or after, and before. */
  readonly since?: Date | null;
  readonly until?: Date | null;
  /** Default `active`. */
  readonly timeline?: "active" | "all";
  /**
   * Sessions left out of the result (a model searching earlier sessions does not want the one it is serving). A filter on what
   * the caller may already view: it only narrows, and the tenant and visibility of the scan are untouched.
   */
  readonly excludeSessionIds?: readonly string[] | null;
  readonly limit?: number;
  /** The host's model; none: only `keyword`, `grep` and `glob`. */
  readonly embedding?: MemoryEmbedding | null;
  /** `grep`'s rows and time. */
  readonly scanBudget?: Partial<ScanBudget>;
};

export type SessionHistoryHit = {
  readonly kind: "edge" | "turn_summary" | "file_unit";
  readonly sessionId: string;
  /** The turn the hit is in; null for a file unit. */
  readonly turnId: string | null;
  /** The turn's place in its session, from 1; null for a file unit. */
  readonly position: number | null;
  /** Which end of the turn; null for a summary and a file unit. */
  readonly edge: TurnEdgeKind | null;
  /** A file unit: the file, its position in the file (from 0), the file's name and the unit's label (`page 12`); null for the others. */
  readonly fileId: string | null;
  readonly unitIndex: number | null;
  readonly fileName: string | null;
  readonly unitLabel: string | null;
  /** The virtual path (`search/Glob.ts`). */
  readonly path: string;
  readonly snippet: string;
  /** Absolute, 0..1 (`relevanceOf`); 1 for a `grep` or `glob` match. */
  readonly relevance: number;
  /** Whether a vector of the query's model took part in this hit's rank. */
  readonly semantic: boolean;
};

export type SessionHistoryResult = {
  readonly hits: readonly SessionHistoryHit[];
  readonly mode: SearchMode;
  /** False: the query was not embedded (or the mode does not embed), so no cosine ranked it. */
  readonly semantic: boolean;
  readonly truncated: boolean;
  readonly bound: SearchBound | null;
  /** Something the model should know about what it asked (the query said nothing a word search can use); left out when there is nothing. */
  readonly notice?: string;
};

/** Said when a word search is asked for words it ignores (short ones, common English ones) and no vector stands in. */
export const NO_DISTINCTIVE_WORDS =
  "the query has no distinctive words (words of fewer than three letters, and very common English words, are ignored), so " +
  "nothing was matched: use more specific words, or a grep pattern or a glob";

type Candidate = {
  readonly kind: "edge" | "turn_summary" | "file_unit";
  readonly ownerId: string;
  readonly sessionId: string;
  readonly turnId: string | null;
  readonly position: number | null;
  readonly edge: TurnEdgeKind | null;
  readonly file: { readonly fileId: string; readonly unitIndex: number; readonly fileName: string; readonly label: string } | null;
  readonly text: string;
  readonly at: number;
  readonly path: string;
};

const refuse = (message: string): SessionRefused => new SessionRefused("invalid_input", message);

/** The text of what a search matches, `grep` and `keyword` and `semantic` alike: a message's text parts, or a summary. */
const textOfCandidate = (candidate: Candidate): string => candidate.text;

export async function searchSessionHistory(env: SessionEnv, input: SearchSessionHistoryInput): Promise<SessionHistoryResult> {
  if (input.tenant === "") {
    throw refuse("tenant must not be empty");
  }
  const limit = input.limit ?? DEFAULT_HISTORY_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
    throw refuse(`limit must be a whole number from 1 to ${MAX_HISTORY_LIMIT}`);
  }
  if (!allowed(env.access, input.caller, null, SessionAction.SearchHistory)) {
    throw new SessionForbidden("history_search_forbidden", "you may not search session history");
  }
  const policy = env.access.visibility(input.caller);
  if (policy.tenant !== null && policy.tenant !== input.tenant) {
    throw new SessionForbidden("history_search_forbidden", "you may not search another tenant's sessions");
  }
  const embedding = input.embedding ?? null;
  const mode = checkedSearchMode(input.mode, embedding);
  const query = input.query ?? null;
  let pattern: RegExp | null = null;
  if (mode === SearchMode.Grep) {
    pattern = compileGrep(input.pattern);
  } else if (mode === SearchMode.Glob) {
    pattern = globRegExp(input.glob);
  } else if (query === null || query.trim() === "") {
    throw refuse(`the search mode ${mode} needs a query`);
  }
  const sources = input.sources ?? Object.values(HistorySource);
  if (sources.length === 0) {
    throw refuse(`sources must name at least one of ${Object.values(HistorySource).join(", ")}`);
  }
  const ofEdges = sources.includes(HistorySource.TurnEdges);
  const ofSummaries = sources.includes(HistorySource.TurnSummaries);
  const ofFileUnits = sources.includes(HistorySource.FileUnits);
  const empty: SessionHistoryResult = { hits: [], mode, semantic: false, truncated: false, bound: null };
  // the tenant bounds the visibility: a policy with no tenant of its own reaches this host's tenant and no other
  const visible = { ...policy, tenant: input.tenant };
  if (visibilityNothing(visible) || (input.sessionTypes != null && input.sessionTypes.length === 0)) {
    return empty;
  }
  const scan: HistoryScan = {
    visible,
    sessionTypes: input.sessionTypes ?? null,
    labels: input.labels ?? null,
    since: input.since ?? null,
    until: input.until ?? null,
    timeline: input.timeline ?? "active",
    edge: input.edge ?? null,
    // in the SQL, with the other filters: an excluded session never uses up the bound
    excludeSessionIds: input.excludeSessionIds ?? null,
    limit: SCAN_BOUND,
  };
  // the query is embedded before the first statement: no transaction is open across the model call
  const vector =
    mode === SearchMode.Keyword || mode === SearchMode.Grep || mode === SearchMode.Glob
      ? null
      : await queryVector(env, embedding, query as string, "session search");

  // the candidates, newest first: edges read from the messages they point at, summaries from their content
  const edges = ofEdges ? await env.uow.search.edges(input.tenant, scan) : [];
  const summaries = ofSummaries ? await env.uow.search.summaries(input.tenant, scan) : [];
  const fileUnits = ofFileUnits ? await env.uow.search.fileUnits(input.tenant, scan) : [];
  const all: Candidate[] = [
    ...edges.map(
      (row): Candidate => ({
        kind: "edge",
        ownerId: edgeOwnerId(row.turnId, row.edge),
        sessionId: row.sessionId,
        turnId: row.turnId,
        position: row.position,
        edge: row.edge,
        file: null,
        text: row.message === null ? "" : aiMessageText(row.message),
        at: row.at === null ? 0 : row.at.getTime(),
        path: edgePath(row.sessionId, row.position, row.edge),
      }),
    ),
    ...summaries.map(
      (row): Candidate => ({
        kind: "turn_summary",
        ownerId: row.summaryId,
        sessionId: row.sessionId,
        turnId: row.turnId,
        position: row.position,
        edge: null,
        file: null,
        text: row.content,
        at: row.at === null ? 0 : row.at.getTime(),
        path: summaryPath(row.sessionId, row.position),
      }),
    ),
    ...fileUnits.map(
      (row): Candidate => ({
        kind: VectorOwnerKind.FileUnit,
        ownerId: row.unitId,
        sessionId: row.sessionId,
        turnId: null,
        position: null,
        edge: null,
        file: { fileId: row.fileId, unitIndex: row.unitIndex, fileName: row.fileName, label: row.label },
        text: row.text,
        at: row.at === null ? 0 : row.at.getTime(),
        path: fileUnitPath(row.sessionId, row.fileId, row.unitIndex),
      }),
    ),
  ].sort((a, b) => b.at - a.at);
  const candidates = all.slice(0, SCAN_BOUND);
  let bound: SearchBound | null =
    edges.length >= SCAN_BOUND || summaries.length >= SCAN_BOUND || fileUnits.length >= SCAN_BOUND || all.length > SCAN_BOUND
      ? { reason: "scan_bound", limit: SCAN_BOUND }
      : null;

  const hit = (candidate: Candidate, snippet: string, relevance: number, semantic: boolean): SessionHistoryHit => ({
    kind: candidate.kind,
    sessionId: candidate.sessionId,
    turnId: candidate.turnId,
    position: candidate.position,
    edge: candidate.edge,
    fileId: candidate.file?.fileId ?? null,
    unitIndex: candidate.file?.unitIndex ?? null,
    fileName: candidate.file?.fileName ?? null,
    unitLabel: candidate.file?.label ?? null,
    path: candidate.path,
    // a file unit's snippet says where it is: "report.pdf, page 12: ..."
    snippet: candidate.file === null ? snippet : `${candidate.file.fileName}, ${candidate.file.label}: ${snippet}`,
    relevance: Math.round(relevance * 1000) / 1000,
    semantic,
  });
  const head = (candidate: Candidate): string => snippetAround(candidate.text, 0, 0, 160);

  if (mode === SearchMode.Glob) {
    const regex = pattern as RegExp;
    // a glob is a regular expression too, and one with many stars backtracks: it runs under the same bound as a grep
    const budget: ScanBudget = { ...DEFAULT_SCAN_BUDGET, ...input.scanBudget };
    const scanned = await grepScan(candidates, (candidate) => candidate.path, regex, budget, limit);
    bound = scanned.stopped ?? bound;
    const hits = scanned.matches.map(({ item }) => hit(item, head(item), 1, false));
    return { ...empty, hits, truncated: bound !== null, bound };
  }

  if (mode === SearchMode.Grep) {
    const budget: ScanBudget = { ...DEFAULT_SCAN_BUDGET, ...input.scanBudget };
    const scanned = await grepScan(candidates, textOfCandidate, pattern as RegExp, budget, limit);
    if (scanned.stopped !== null) {
      bound = scanned.stopped;
    } else if (scanned.matches.length >= limit) {
      // enough were found before the end: what is unread is not owed
      bound = null;
    }
    const hits = scanned.matches.map(({ item, index, length }) =>
      hit(item, snippetAround(item.text, index, length), 1, false),
    );
    return { ...empty, hits, truncated: bound !== null, bound };
  }

  // keyword, hybrid, semantic: the query's words and, when it can be embedded, the nearest vectors of the same model and size
  const text = query as string;
  const nearest = new Map<string, number>();
  if (vector !== null && embedding !== null) {
    const kinds: VectorOwnerKind[] = [
      ...(ofEdges ? [VectorOwnerKind.Edge] : []),
      ...(ofSummaries ? [VectorOwnerKind.TurnSummary] : []),
      ...(ofFileUnits ? [VectorOwnerKind.FileUnit] : []),
    ];
    for (const ownerKind of kinds) {
      const near = await env.uow.vectorIndex.nearest({
        vector,
        model: embedding.model,
        k: SCAN_BOUND,
        scanLimit: SCAN_BOUND,
        within: {
          kind: "history",
          tenant: input.tenant,
          ownerKind,
          visible,
          // the same candidates as the scan above (type, labels, time, timeline, edge, exclusions), in the SQL: a filtered search never
          // spends the bound on a turn it filtered out, nor loses a candidate's vector to one
          candidates: scan,
        },
      });
      if (near.truncated) {
        // the vectors of the candidates are cut at the bound as the candidates are: the nearest of the oldest may be missing
        bound ??= { reason: "scan_bound", limit: SCAN_BOUND };
      }
      // an owner is as near as its best vector
      for (const one of near.hits) {
        nearest.set(`${ownerKind}\u0000${one.ownerId}`, one.score);
      }
    }
  }
  const terms = queryTerms(text);
  const ranked = rankChannels({
    items: candidates,
    textOf: textOfCandidate,
    similarityOf: (candidate) =>
      nearest.get(`${candidate.kind}\u0000${candidate.ownerId}`) ?? null,
    terms,
    limit,
    // `semantic` asks for the vectors alone, once there are some: with no vector to ask, the words are what there is
    words: !(mode === SearchMode.Semantic && vector !== null),
    semantic: vector !== null,
  });
  const hits = ranked.map(({ item, relevance, similarity, coverage }) =>
    hit(item, coverage > 0 ? snippetOfTerms(item.text, terms) : head(item), relevance, similarity !== null),
  );
  return {
    ...empty,
    hits,
    semantic: vector !== null,
    truncated: bound !== null,
    bound,
    ...(vector === null && terms.length === 0 ? { notice: NO_DISTINCTIVE_WORDS } : {}),
  };
}

// ── the wire ───────────────────────────────────────────────────────────────────

/** What a tool call (or a client) says, in wire names: snake_case. */
export const SessionHistoryRequestSchema = z.strictObject({
  mode: z.string().nullable().optional(),
  query: z.string().nullable().optional(),
  pattern: z.string().nullable().optional(),
  glob: z.string().nullable().optional(),
  sources: z.array(z.enum([HistorySource.TurnEdges, HistorySource.TurnSummaries, HistorySource.FileUnits])).optional(),
  edge: z.enum([TurnEdgeKind.First, TurnEdgeKind.Last]).nullable().optional(),
  session_types: z.array(z.string()).nullable().optional(),
  labels: z.record(z.string(), z.union([z.string(), z.array(z.string())])).nullable().optional(),
  since: z.coerce.date().nullable().optional(),
  until: z.coerce.date().nullable().optional(),
  timeline: z.enum(["active", "all"]).optional(),
  exclude_session_ids: z.array(z.string().min(1)).max(100).nullable().optional(),
  limit: z.number().int().min(1).max(MAX_HISTORY_LIMIT).optional(),
});
export type SessionHistoryRequest = z.infer<typeof SessionHistoryRequestSchema>;

/** The request in TypeScript's names. The tenant, the caller and the embedding are the host's, never in it. */
export function historyRequestOf(
  request: SessionHistoryRequest,
): Omit<SearchSessionHistoryInput, "tenant" | "caller" | "embedding" | "scanBudget"> {
  const labels =
    request.labels === null || request.labels === undefined
      ? null
      : Object.fromEntries(Object.entries(request.labels).map(([key, value]) => [key, typeof value === "string" ? [value] : value]));
  return {
    mode: request.mode ?? null,
    query: request.query ?? null,
    pattern: request.pattern ?? null,
    glob: request.glob ?? null,
    ...(request.sources === undefined ? {} : { sources: request.sources }),
    edge: request.edge ?? null,
    sessionTypes: request.session_types ?? null,
    labels,
    since: request.since ?? null,
    until: request.until ?? null,
    ...(request.timeline === undefined ? {} : { timeline: request.timeline }),
    excludeSessionIds: request.exclude_session_ids ?? null,
    ...(request.limit === undefined ? {} : { limit: request.limit }),
  };
}

/** A hit as a model reads it: wire names, snake_case. */
export function historyHitWire(found: SessionHistoryHit): Record<string, unknown> {
  return {
    kind: found.kind,
    session_id: found.sessionId,
    turn_id: found.turnId,
    position: found.position,
    edge: found.edge,
    ...(found.fileId === null ? {} : { file_id: found.fileId, unit_index: found.unitIndex, file_name: found.fileName, unit_label: found.unitLabel }),
    path: found.path,
    snippet: found.snippet,
    relevance: found.relevance,
    semantic: found.semantic,
  };
}

/** A result as a model reads it. */
export function historyResultWire(result: SessionHistoryResult): Record<string, unknown> {
  return {
    mode: result.mode,
    semantic: result.semantic,
    truncated: result.truncated,
    ...(result.bound === null ? {} : { bound: { reason: result.bound.reason, limit: result.bound.limit } }),
    ...(result.notice === undefined ? {} : { notice: result.notice }),
    hits: result.hits.map(historyHitWire),
  };
}
