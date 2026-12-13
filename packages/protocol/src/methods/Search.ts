import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { cursorParam, limitParam } from "../wire/Pagination";
import { Count, Id, IsoInstant } from "../wire/Primitives";
import { HistoryHit, HistorySource, MemoryHit, ReadScope, SearchMode, TimelineScope } from "../wire/Views";
import { FileUnit } from "../wire/Views";
import { FileBrief } from "./Files";

const str = z.string();
const int = z.number().int();

/** What stopped a scan early (`truncated` says something was left unread). */
export const SearchBound = z.object({ reason: z.enum(["scan_bound", "scan_budget", "timeout"]), limit: int });

// ── history.read parts: "as a model reads them" ─────────────────────────────────

const ReadPart = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: str }),
  z.object({
    kind: z.literal("file"),
    media_type: str,
    name: str.nullable().optional(),
    source: str,
    bytes: Count.optional(),
    uri: str.optional(),
    file_id: Id.optional(),
  }),
  z.object({ kind: z.literal("tool_use"), tool_use_id: str, name: str, input: str.meta({ description: "The input as a string" }) }),
  z.object({ kind: z.literal("tool_result"), tool_use_id: str, is_error: z.boolean(), output: str }),
  z.object({ kind: z.literal("reasoning"), chars: Count }),
]);

const ReadMessage = z.object({
  id: Id,
  role: str,
  parts: z.array(ReadPart),
  truncated: z.boolean(),
  edge: z.enum(["first", "last"]).optional(),
});

const ReadTurn = z.object({
  turn_id: Id,
  position: int,
  edges: z.array(ReadMessage).optional(),
  summary: z.unknown().optional(),
  summaries: z.array(z.unknown()).optional(),
  messages: z.array(ReadMessage).optional(),
  messages_omitted: Count.optional(),
  truncated: z.boolean(),
});

const range = z.strictObject({ from: z.number().int().min(1).optional(), to: z.number().int().min(1).optional() });

/** The scope filter of a memory search: `null` is any, a list is one of these, an empty list is none. */
const nullableList = z.array(str).nullable().optional();

export const search = methodsOf([
  defineMethod({
    method: "history.search",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/history/search`, status: 200, safe: true },
    summary: "Search the caller's session history (turn edges, turn summaries, file units) in five modes",
    params: z.strictObject({
      mode: SearchMode.optional().meta({ description: "hybrid with an embedding, else keyword" }),
      query: str.optional().meta({ description: "Modes hybrid, semantic, keyword" }),
      pattern: str.max(200).optional().meta({ description: "Mode grep: a case-insensitive JavaScript regex" }),
      glob: str.max(200).optional().meta({ description: "Mode glob, over sessions/<session_id>/turns/<position>/first|last|summary and sessions/<session_id>/files/<file_id>/<unit_index>" }),
      sources: z.array(HistorySource).optional().meta({ description: "All three when absent" }),
      edge: z.enum(["first", "last"]).optional().meta({ description: "Edges only" }),
      session_types: z.array(str).optional(),
      labels: z.record(z.string(), z.array(str)).optional().meta({ description: "Each key must hold one of its values" }),
      since: IsoInstant.optional().meta({ description: "When the turn started, or the file was attached" }),
      until: IsoInstant.optional(),
      timeline: TimelineScope.default("active"),
      exclude_session_ids: z.array(Id).optional(),
      limit: limitParam(1, 100, 20),
    }),
    result: z.object({
      hits: z.array(HistoryHit),
      mode: SearchMode,
      semantic: z.boolean(),
      truncated: z.boolean(),
      bound: SearchBound.nullable(),
      notice: str.optional(),
      next_cursor: str.nullable(),
    }),
    errors: ["history_search_forbidden", "invalid_input", "mode_unavailable", "bad_pattern", "pattern_too_long"],
    scope: Scope.HistoryRead,
    host: "searchHistory",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
  defineMethod({
    method: "history.read",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/sessions/{session_id}/history/read`, status: 200, safe: true },
    summary: "Read turns of a session as a model reads them, bounded by turns and characters a page",
    params: z.strictObject({
      session_id: Id,
      turns: z.union([range, z.strictObject({ ids: z.array(Id).max(100) })]).optional().meta({ description: "Positions from 1, inclusive (a side left out is open), or at most 100 turn ids; all when absent" }),
      scopes: z.array(ReadScope).min(1).meta({ description: "file_units stands alone" }),
      file_id: Id.optional().meta({ description: "With file_units" }),
      units: range.extend({ from: z.number().int().min(0).optional(), to: z.number().int().min(0).optional() }).optional(),
      timeline: TimelineScope.default("active"),
      limit: limitParam(1, 100, 20),
      max_chars: z.number().int().min(200).max(100000).default(20000),
      cursor: cursorParam,
    }),
    result: z.object({
      session_id: Id,
      turns: z.array(ReadTurn),
      file: FileBrief.optional(),
      units: z.array(FileUnit).optional(),
      notice: str.optional(),
      next_cursor: str.nullable(),
      truncated: z.boolean(),
      chars: Count,
      max_chars: Count,
    }),
    errors: ["session_not_found", "turn_not_found", "read_full_forbidden", "invalid_input", "invalid_cursor", "file_not_found"],
    scope: Scope.HistoryRead,
    host: "readHistory",
    hostStatus: "EXISTS",
    idempotent: true,
  }),
  defineMethod({
    method: "memory.search",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/memory/search`, status: 200, safe: true },
    summary: "Search memory facts under the audience of the caller and each type's visibility",
    params: z.strictObject({
      text: str.optional(),
      mode: SearchMode.optional(),
      keywords: z.array(str).max(20).optional(),
      keywords_mode: z.enum(["any", "all"]).optional(),
      pattern: str.max(256).optional(),
      glob: str.optional(),
      scope: z
        .strictObject({
          agent_refs: nullableList,
          session_types: nullableList,
          owner_ids: nullableList,
          session_ids: nullableList,
          team_refs: nullableList,
        })
        .optional(),
      kinds: z.array(str).optional(),
      since: IsoInstant.optional(),
      include_superseded: z.boolean().default(false),
      tags: z.array(str).max(12).optional(),
      tags_mode: z.enum(["any", "all"]).optional(),
      limit: limitParam(1, 100, 20),
      min_relevance: z.union([z.number(), z.literal("auto")]).optional(),
    }),
    result: z.object({
      hits: z.array(MemoryHit),
      semantic: z.boolean(),
      truncated: z.boolean().optional(),
      bound: SearchBound.nullable().optional(),
      notice: str.optional(),
    }),
    errors: ["memory_search_forbidden", "invalid_input", "mode_unavailable", "bad_pattern", "pattern_too_long", "search_timeout"],
    scope: Scope.MemoryRead,
    host: "searchMemory",
    hostStatus: "EXTEND",
    idempotent: true,
  }),
]);
