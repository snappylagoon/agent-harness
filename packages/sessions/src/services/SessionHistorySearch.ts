
import { z } from "zod";

import type { AiCaller } from "@agent-harness/core/Authoring";
import { aiMessageText } from "@agent-harness/core/Authoring";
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
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly mode?: string | null;
  readonly query?: string | null;
  readonly pattern?: string | null;
  readonly glob?: string | null;
  readonly sources?: readonly HistorySource[] | null;
  readonly edge?: TurnEdgeKind | null;
  readonly sessionTypes?: readonly string[] | null;
  readonly labels?: Readonly<Record<string, readonly string[]>> | null;
  readonly since?: Date | null;
  readonly until?: Date | null;
  readonly timeline?: "active" | "all";
  readonly excludeSessionIds?: readonly string[] | null;
  readonly limit?: number;
  readonly embedding?: MemoryEmbedding | null;
  readonly scanBudget?: Partial<ScanBudget>;
};

export type SessionHistoryHit = {
  readonly kind: "edge" | "turn_summary" | "file_unit";
  readonly sessionId: string;
  readonly turnId: string | null;
  readonly position: number | null;
  readonly edge: TurnEdgeKind | null;
  readonly fileId: string | null;
  readonly unitIndex: number | null;
  readonly fileName: string | null;
  readonly unitLabel: string | null;
  readonly path: string;
  readonly snippet: string;
  readonly relevance: number;
  readonly semantic: boolean;
};

export type SessionHistoryResult = {
  readonly hits: readonly SessionHistoryHit[];
  readonly mode: SearchMode;
  readonly semantic: boolean;
  readonly truncated: boolean;
  readonly bound: SearchBound | null;
  readonly notice?: string;
};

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
    excludeSessionIds: input.excludeSessionIds ?? null,
    limit: SCAN_BOUND,
  };
  const vector =
    mode === SearchMode.Keyword || mode === SearchMode.Grep || mode === SearchMode.Glob
      ? null
      : await queryVector(env, embedding, query as string, "session search");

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
    snippet: candidate.file === null ? snippet : `${candidate.file.fileName}, ${candidate.file.label}: ${snippet}`,
    relevance: Math.round(relevance * 1000) / 1000,
    semantic,
  });
  const head = (candidate: Candidate): string => snippetAround(candidate.text, 0, 0, 160);

  if (mode === SearchMode.Glob) {
    const regex = pattern as RegExp;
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
      bound = null;
    }
    const hits = scanned.matches.map(({ item, index, length }) =>
      hit(item, snippetAround(item.text, index, length), 1, false),
    );
    return { ...empty, hits, truncated: bound !== null, bound };
  }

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
          candidates: scan,
        },
      });
      if (near.truncated) {
        bound ??= { reason: "scan_bound", limit: SCAN_BOUND };
      }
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
