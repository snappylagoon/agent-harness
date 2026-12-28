
import { z } from "zod";

import type { AiCaller } from "@agent-harness/core/Authoring";
import { AiErrorCode, assertNever } from "@agent-harness/core";
import { aiBytesSize, aiIsDisplayOnlyPart } from "@agent-harness/core/Authoring";
import type { AiFile, AiMessage } from "@agent-harness/core/Authoring";
import { allowed, SessionAction } from "../Access";
import { SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import { FileIngestState } from "../records";
import type { SessionFile, SessionFileUnit, SessionTurn } from "../records";
import type { SessionTurnSummary } from "../records";
import { loadSession } from "./Support";
import type { SessionEnv } from "./Support";

export const ReadScope = {
  TurnEdges: "turn_edges",
  TurnSummaries: "turn_summaries",
  TurnFull: "turn_full",
  FileUnits: "file_units",
} as const;
export type ReadScope = (typeof ReadScope)[keyof typeof ReadScope];

export const DEFAULT_READ_LIMIT = 20;
export const MAX_READ_LIMIT = 100;
export const DEFAULT_READ_CHARS = 20_000;
export const MAX_READ_CHARS = 100_000;
const MIN_READ_CHARS = 200;
export const MAX_TURN_IDS = 100;

export type TurnSelection = { readonly from?: number | null; readonly to?: number | null } | { readonly ids: readonly string[] };

export type ReadSessionHistoryInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turns?: TurnSelection | null;
  readonly scopes: readonly ReadScope[];
  readonly fileId?: string | null;
  readonly units?: { readonly from?: number | null; readonly to?: number | null } | null;
  readonly timeline?: "active" | "all";
  readonly limit?: number;
  readonly maxChars?: number;
  readonly cursor?: string | null;
};

export type ReadPart = Readonly<Record<string, unknown>> & { readonly kind: string };

export type ReadMessage = {
  readonly id: string;
  readonly role: string;
  readonly parts: readonly ReadPart[];
  readonly truncated: boolean;
};

export type ReadEdge = ReadMessage & { readonly edge: "first" | "last" };

export type ReadSummary = { readonly timelineId: string; readonly text: string; readonly truncated: boolean };

export type ReadTurn = {
  readonly turnId: string;
  readonly position: number;
  readonly edges?: readonly ReadEdge[];
  readonly summary?: ReadSummary;
  readonly summaries?: readonly ReadSummary[];
  readonly messages?: readonly ReadMessage[];
  readonly messagesOmitted?: number;
  readonly truncated: boolean;
};

export type ReadFile = {
  readonly fileId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly ingestState: string;
  readonly ingestError: string | null;
  readonly unitCount: number;
};

export type ReadUnit = {
  readonly unitIndex: number;
  readonly kind: string;
  readonly label: string;
  readonly text: string;
  readonly truncated: boolean;
};

export type ReadSessionHistoryResult = {
  readonly sessionId: string;
  readonly turns: readonly ReadTurn[];
  readonly file?: ReadFile;
  readonly units?: readonly ReadUnit[];
  readonly notice?: string;
  readonly nextCursor: string | null;
  readonly truncated: boolean;
  readonly chars: number;
  readonly maxChars: number;
};

const refuse = (message: string): SessionRefused => new SessionRefused("invalid_input", message);


class Room {
  constructor(public left: number) {}

  take(text: string): { readonly text: string; readonly cut: boolean } {
    if (text.length <= this.left) {
      this.left -= text.length;
      return { text, cut: false };
    }
    let end = Math.max(0, this.left);
    const last = text.charCodeAt(end - 1);
    if (end > 0 && last >= 0xd800 && last <= 0xdbff) {
      end -= 1;
    }
    const kept = text.slice(0, end);
    this.left = 0;
    return { text: kept, cut: true };
  }
}

function describedFile(file: AiFile): ReadPart {
  const source = file.source;
  const where: Record<string, unknown> =
    source.kind === "bytes"
      ? { source: "bytes", bytes: aiBytesSize(source) }
      : source.kind === "uri"
        ? { source: "uri", uri: source.uri }
        : source.kind === "stored_file"
          ? { source: "stored_file", file_id: source.fileId }
          : { source: "provider_file", provider: source.provider, file_id: source.fileId };
  return { kind: "file", media_type: file.mediaType, name: file.name, ...where };
}

type Rendered = { readonly parts: readonly ReadPart[]; readonly cut: boolean };

function partsOf(message: AiMessage, room: Room): Rendered {
  const parts: ReadPart[] = [];
  let cut = false;
  for (const part of message.content) {
    switch (part.kind) {
      case "text": {
        if (aiIsDisplayOnlyPart(part)) {
          break;
        }
        const taken = room.take(part.text);
        cut ||= taken.cut;
        parts.push({ kind: "text", text: taken.text, ...(taken.cut ? { truncated: true } : {}) });
        break;
      }
      case "file":
        parts.push(describedFile(part));
        break;
      case "tool_use": {
        const taken = room.take(JSON.stringify(part.input));
        cut ||= taken.cut;
        parts.push({ kind: "tool_use", tool_use_id: part.toolUseId, name: part.name, input: taken.text, ...(taken.cut ? { truncated: true } : {}) });
        break;
      }
      case "tool_result": {
        const taken = room.take(part.output);
        cut ||= taken.cut;
        parts.push({
          kind: "tool_result",
          tool_use_id: part.toolUseId,
          is_error: part.isError,
          output: taken.text,
          ...(taken.cut ? { truncated: true } : {}),
        });
        break;
      }
      case "reasoning":
        parts.push({ kind: "reasoning", chars: part.text.length });
        break;
      case "embedding":
      case "cache_point":
      case "extension":
        break;
      default:
        return assertNever(part, "content part");
    }
  }
  return { parts, cut };
}

function messageOf(message: AiMessage, room: Room): ReadMessage {
  const { parts, cut } = partsOf(message, room);
  return { id: message.id ?? "", role: message.role.value, parts, truncated: cut };
}


type Place = { readonly position: number; readonly id: string };

const encodeCursor = (place: Place): string => Buffer.from(`${place.position}:${place.id}`).toString("base64url");

function decodeCursor(cursor: string): Place {
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  const split = text.indexOf(":");
  const position = Number(text.slice(0, split));
  const id = text.slice(split + 1);
  if (split < 1 || !Number.isInteger(position) || position < 1 || id === "") {
    throw new SessionRefused("invalid_cursor", "the cursor is not one this read gave");
  }
  return { position, id };
}

const before = (a: Place, b: Place): number => (a.position !== b.position ? a.position - b.position : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);


function checkedInput(input: ReadSessionHistoryInput): { limit: number; maxChars: number } {
  if (input.tenant === "") {
    throw refuse("tenant must not be empty");
  }
  const limit = input.limit ?? DEFAULT_READ_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_READ_LIMIT) {
    throw refuse(`limit must be a whole number from 1 to ${MAX_READ_LIMIT}`);
  }
  const maxChars = input.maxChars ?? DEFAULT_READ_CHARS;
  if (!Number.isInteger(maxChars) || maxChars < MIN_READ_CHARS || maxChars > MAX_READ_CHARS) {
    throw refuse(`max_chars must be a whole number from ${MIN_READ_CHARS} to ${MAX_READ_CHARS}`);
  }
  if (input.scopes.length === 0) {
    throw refuse("scopes must name at least one of turn_edges, turn_summaries, turn_full, file_units");
  }
  const known: readonly string[] = Object.values(ReadScope);
  for (const scope of input.scopes) {
    if (!known.includes(scope)) {
      throw refuse(`unknown scope ${JSON.stringify(scope)}; allowed: ${known.join(", ")}`);
    }
  }
  const ofFile = input.scopes.includes(ReadScope.FileUnits);
  if (ofFile && input.scopes.length > 1) {
    throw refuse("file_units is read on its own: it is not combined with turn_edges, turn_summaries or turn_full");
  }
  if (ofFile && (input.fileId ?? null) === null) {
    throw refuse("file_units needs a file_id (from attachment_list)");
  }
  if (!ofFile && (input.fileId != null || input.units != null)) {
    throw refuse("file_id and the unit range are for the file_units scope");
  }
  for (const [name, value] of [["from_unit", input.units?.from], ["to_unit", input.units?.to]] as const) {
    if (value !== undefined && value !== null && (!Number.isInteger(value) || value < 0)) {
      throw refuse(`${name} must be a whole number from 0`);
    }
  }
  if (input.units?.from != null && input.units.to != null && input.units.from > input.units.to) {
    throw refuse("from_unit must not be above to_unit");
  }
  const turns = input.turns ?? null;
  if (turns !== null && "ids" in turns) {
    if (turns.ids.length === 0 || turns.ids.length > MAX_TURN_IDS) {
      throw refuse(`turn ids must be from 1 to ${MAX_TURN_IDS}`);
    }
  } else if (turns !== null) {
    for (const [name, value] of [["from", turns.from], ["to", turns.to]] as const) {
      if (value !== undefined && value !== null && (!Number.isInteger(value) || value < 1)) {
        throw refuse(`${name} must be a whole number from 1`);
      }
    }
    if (turns.from != null && turns.to != null && turns.from > turns.to) {
      throw refuse("from must not be above to");
    }
  }
  return { limit, maxChars };
}

async function turnsOf(env: SessionEnv, sessionId: string, activeTimelineId: string | null, timeline: "active" | "all"): Promise<SessionTurn[]> {
  const found = new Map<string, SessionTurn>();
  if (timeline === "active") {
    if (activeTimelineId !== null) {
      for (const turn of await env.uow.turns.onTimeline(activeTimelineId)) {
        found.set(turn.id, turn);
      }
    }
  } else {
    for (const one of await env.uow.timelines.ofSession(sessionId)) {
      for (const turn of await env.uow.turns.onTimeline(one.id)) {
        found.set(turn.id, turn);
      }
    }
  }
  return [...found.values()].filter((turn) => turn.sessionId === sessionId).sort((a, b) => before({ position: a.depth, id: a.id }, { position: b.depth, id: b.id }));
}

export async function readSessionHistory(env: SessionEnv, input: ReadSessionHistoryInput): Promise<ReadSessionHistoryResult> {
  const { limit, maxChars } = checkedInput(input);
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  if (session.tenant !== input.tenant) {
    throw new SessionNotFound("session_not_found", `no session ${input.sessionId}`);
  }
  const scopes = new Set(input.scopes);
  if (scopes.has(ReadScope.FileUnits)) {
    return await readFileUnits(env, session.id, input, limit, maxChars);
  }
  if (scopes.has(ReadScope.TurnFull) && !allowed(env.access, input.caller, session, SessionAction.ReadFull)) {
    throw new SessionForbidden("read_full_forbidden", "you may read this session's edges and summaries, not whole turns");
  }
  const timeline = input.timeline ?? "active";
  const cursor = input.cursor === undefined || input.cursor === null ? null : decodeCursor(input.cursor);
  const reachable = await turnsOf(env, session.id, session.activeTimelineId, timeline);

  let chosen: SessionTurn[];
  const selection = input.turns ?? null;
  if (selection !== null && "ids" in selection) {
    const byId = new Map(reachable.map((turn) => [turn.id, turn] as const));
    chosen = [];
    for (const id of new Set(selection.ids)) {
      const turn = byId.get(id);
      if (turn === undefined) {
        throw new SessionNotFound("turn_not_found", `no turn ${id} in session ${session.id}`);
      }
      chosen.push(turn);
    }
    chosen.sort((a, b) => before({ position: a.depth, id: a.id }, { position: b.depth, id: b.id }));
  } else {
    const from = selection?.from ?? 1;
    const to = selection?.to ?? Number.POSITIVE_INFINITY;
    chosen = reachable.filter((turn) => turn.depth >= from && turn.depth <= to);
  }
  const rest = cursor === null ? chosen : chosen.filter((turn) => before({ position: turn.depth, id: turn.id }, cursor) > 0);

  const summaries = new Map<string, SessionTurnSummary[]>();
  if (scopes.has(ReadScope.TurnSummaries) && rest.length > 0) {
    const kept = await env.uow.summaries.turnSummariesOf(session.id, timeline === "active" ? session.activeTimelineId : null);
    for (const summary of kept) {
      summaries.set(summary.turnId, [...(summaries.get(summary.turnId) ?? []), summary]);
    }
  }

  const out: ReadTurn[] = [];
  let used = 0;
  let cut = false;
  let next: string | null = null;
  for (const [index, turn] of rest.entries()) {
    if (out.length >= limit) {
      next = encodeCursor({ position: (rest[index - 1] as SessionTurn).depth, id: (rest[index - 1] as SessionTurn).id });
      break;
    }
    const room = new Room(maxChars);
    const read = await readTurn(env, turn, scopes, timeline, summaries.get(turn.id) ?? [], room);
    const size = maxChars - room.left;
    if (out.length > 0 && used + size > maxChars) {
      next = encodeCursor({ position: (rest[index - 1] as SessionTurn).depth, id: (rest[index - 1] as SessionTurn).id });
      break;
    }
    out.push(read);
    used += size;
    cut ||= read.truncated;
  }
  return { sessionId: session.id, turns: out, nextCursor: next, truncated: cut, chars: used, maxChars };
}


const encodeUnitCursor = (index: number): string => Buffer.from(`u:${index}`).toString("base64url");

function decodeUnitCursor(cursor: string): number {
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  const index = Number(text.startsWith("u:") ? text.slice(2) : Number.NaN);
  if (!Number.isInteger(index) || index < 0) {
    throw new SessionRefused("invalid_cursor", "the cursor is not one this read gave");
  }
  return index;
}

export function ingestNotice(file: Pick<SessionFile, "name" | "ingestState" | "ingestError">): string {
  switch (file.ingestState) {
    case FileIngestState.Pending:
    case FileIngestState.Extracting:
      return `${file.name} is still waiting to be read into text: try again later`;
    case FileIngestState.Failed:
      return `${file.name} could not be read into text (${file.ingestError ?? "failed"})`;
    case FileIngestState.Unsupported:
      return `${file.name} is of a kind that is not read into text (${file.ingestError ?? "unsupported"})`;
    case FileIngestState.Skipped:
      return `${file.name} was not read into text (no extractor took it, or ingestion is off)`;
    case FileIngestState.Ready:
      return `${file.name} has no text units`;
    default:
      return assertNever(file.ingestState, "file ingest state");
  }
}

function unitOf(unit: SessionFileUnit, room: Room): ReadUnit {
  const taken = room.take(unit.text);
  return { unitIndex: unit.unitIndex, kind: unit.kind, label: unit.label, text: taken.text, truncated: taken.cut };
}

async function readFileUnits(
  env: SessionEnv,
  sessionId: string,
  input: ReadSessionHistoryInput,
  limit: number,
  maxChars: number,
): Promise<ReadSessionHistoryResult> {
  const fileId = input.fileId as string;
  const file = await env.uow.sessionFiles.get(fileId);
  if (file === null || file.deletedAt !== null || file.sessionId !== sessionId) {
    throw new SessionNotFound(AiErrorCode.FileNotFound, `no file ${fileId} in session ${sessionId}`);
  }
  const info: ReadFile = {
    fileId: file.id,
    name: file.name,
    mediaType: file.mediaType,
    ingestState: file.ingestState,
    ingestError: file.ingestError,
    unitCount: file.unitCount,
  };
  const empty = { sessionId, turns: [], file: info, units: [], nextCursor: null, truncated: false, chars: 0, maxChars };
  if (file.ingestState !== FileIngestState.Ready) {
    return { ...empty, notice: ingestNotice(file) };
  }
  const after = input.cursor == null ? null : decodeUnitCursor(input.cursor);
  const from = Math.max(input.units?.from ?? 0, after ?? 0);
  const found = await env.uow.sessionFileUnits.listByFile(file.id, { from, ...(input.units?.to == null ? {} : { to: input.units.to }) });
  const room = new Room(maxChars);
  const units: ReadUnit[] = [];
  let next: string | null = null;
  let cut = false;
  for (const [at, unit] of found.entries()) {
    if (units.length >= limit || (units.length > 0 && room.left <= 0)) {
      next = encodeUnitCursor(unit.unitIndex);
      break;
    }
    const read = unitOf(unit, room);
    units.push(read);
    if (read.truncated) {
      cut = true;
      const following = found[at + 1];
      next = following === undefined ? null : encodeUnitCursor(following.unitIndex);
      break;
    }
  }
  const text = units.reduce((sum, unit) => sum + unit.text.length, 0);
  return { ...empty, units, nextCursor: next, truncated: cut, chars: text, ...(units.length === 0 ? { notice: `${file.name} has no text in that range` } : {}) };
}

async function readTurn(
  env: SessionEnv,
  turn: SessionTurn,
  scopes: ReadonlySet<ReadScope>,
  timeline: "active" | "all",
  summaries: readonly SessionTurnSummary[],
  room: Room,
): Promise<ReadTurn> {
  let truncated = false;
  const read: { -readonly [K in keyof ReadTurn]?: ReadTurn[K] } = { turnId: turn.id, position: turn.depth };
  if (scopes.has(ReadScope.TurnEdges)) {
    const edges: ReadEdge[] = [];
    for (const edge of [...(await env.uow.edges.ofTurn(turn.id))].sort((a, b) => (a.edge < b.edge ? -1 : a.edge > b.edge ? 1 : 0))) {
      const stored = await env.uow.messages.get(turn.id, edge.messageId);
      const message: ReadMessage =
        stored === null
          ? { id: edge.messageId, role: edge.role, parts: [], truncated: false }
          : { ...messageOf(stored.message, room), id: edge.messageId };
      truncated ||= message.truncated;
      edges.push({ ...message, edge: edge.edge });
    }
    read.edges = edges;
  }
  if (scopes.has(ReadScope.TurnSummaries) && summaries.length > 0) {
    const shown = summaries.map((summary): ReadSummary => {
      const taken = room.take(summary.content);
      truncated ||= taken.cut;
      return { timelineId: summary.timelineId, text: taken.text, truncated: taken.cut };
    });
    if (timeline === "active") {
      read.summary = shown[0] as ReadSummary;
    } else {
      read.summaries = shown;
    }
  }
  if (scopes.has(ReadScope.TurnFull)) {
    const stored = [...(await env.uow.messages.ofTurns([turn.id]))].sort((a, b) => a.sequence - b.sequence);
    const messages: ReadMessage[] = [];
    for (const one of stored) {
      if (room.left <= 0) {
        break;
      }
      const message = messageOf(one.message, room);
      truncated ||= message.truncated;
      messages.push(message);
    }
    read.messages = messages;
    if (messages.length < stored.length) {
      read.messagesOmitted = stored.length - messages.length;
      truncated = true;
    }
  }
  return { ...(read as ReadTurn), truncated };
}


export const SessionReadRequestSchema = z.strictObject({
  session_id: z.string().min(1),
  scopes: z.array(z.enum([ReadScope.TurnEdges, ReadScope.TurnSummaries, ReadScope.TurnFull, ReadScope.FileUnits])).min(1).max(4),
  file_id: z.string().min(1).nullable().optional(),
  from_unit: z.number().int().min(0).nullable().optional(),
  to_unit: z.number().int().min(0).nullable().optional(),
  from_position: z.number().int().min(1).nullable().optional(),
  to_position: z.number().int().min(1).nullable().optional(),
  turn_ids: z.array(z.string().min(1)).min(1).max(MAX_TURN_IDS).nullable().optional(),
  timeline: z.enum(["active", "all"]).optional(),
  limit: z.number().int().min(1).max(MAX_READ_LIMIT).optional(),
  max_chars: z.number().int().min(MIN_READ_CHARS).max(MAX_READ_CHARS).optional(),
  cursor: z.string().min(1).nullable().optional(),
});
export type SessionReadRequest = z.infer<typeof SessionReadRequestSchema>;

export function readRequestOf(request: SessionReadRequest): Omit<ReadSessionHistoryInput, "tenant" | "caller"> {
  const ids = request.turn_ids ?? null;
  const ranged = request.from_position != null || request.to_position != null;
  if (ids !== null && ranged) {
    throw refuse("name turn_ids or a range (from_position, to_position), not both");
  }
  const turns: TurnSelection | null = ids !== null ? { ids } : ranged ? { from: request.from_position ?? null, to: request.to_position ?? null } : null;
  const ranged_units = request.from_unit != null || request.to_unit != null;
  return {
    sessionId: request.session_id,
    scopes: [...new Set(request.scopes)],
    turns,
    ...(request.file_id == null ? {} : { fileId: request.file_id }),
    ...(ranged_units ? { units: { from: request.from_unit ?? null, to: request.to_unit ?? null } } : {}),
    ...(request.timeline === undefined ? {} : { timeline: request.timeline }),
    ...(request.limit === undefined ? {} : { limit: request.limit }),
    ...(request.max_chars === undefined ? {} : { maxChars: request.max_chars }),
    cursor: request.cursor ?? null,
  };
}

const messageWire = (message: ReadMessage): Record<string, unknown> => ({
  message_id: message.id,
  role: message.role,
  parts: message.parts,
  ...(message.truncated ? { truncated: true } : {}),
});

const summaryWire = (summary: ReadSummary): Record<string, unknown> => ({
  timeline_id: summary.timelineId,
  text: summary.text,
  ...(summary.truncated ? { truncated: true } : {}),
});

export function readResultWire(result: ReadSessionHistoryResult): Record<string, unknown> {
  return {
    session_id: result.sessionId,
    truncated: result.truncated,
    chars: result.chars,
    max_chars: result.maxChars,
    next_cursor: result.nextCursor,
    ...(result.file === undefined
      ? {}
      : {
          file: {
            file_id: result.file.fileId,
            name: result.file.name,
            media_type: result.file.mediaType,
            ingest_state: result.file.ingestState,
            ...(result.file.ingestError === null ? {} : { ingest_error: result.file.ingestError }),
            unit_count: result.file.unitCount,
          },
        }),
    ...(result.units === undefined
      ? {}
      : {
          units: result.units.map((unit) => ({
            unit_index: unit.unitIndex,
            kind: unit.kind,
            label: unit.label,
            text: unit.text,
            ...(unit.truncated ? { truncated: true } : {}),
          })),
        }),
    ...(result.notice === undefined ? {} : { notice: result.notice }),
    turns: result.turns.map((turn) => ({
      turn_id: turn.turnId,
      position: turn.position,
      ...(turn.edges === undefined ? {} : { edges: turn.edges.map((edge) => ({ edge: edge.edge, ...messageWire(edge) })) }),
      ...(turn.summary === undefined ? {} : { summary: summaryWire(turn.summary) }),
      ...(turn.summaries === undefined ? {} : { summaries: turn.summaries.map(summaryWire) }),
      ...(turn.messages === undefined ? {} : { messages: turn.messages.map(messageWire) }),
      ...(turn.messagesOmitted === undefined ? {} : { messages_omitted: turn.messagesOmitted }),
      ...(turn.truncated ? { truncated: true } : {}),
    })),
  };
}
