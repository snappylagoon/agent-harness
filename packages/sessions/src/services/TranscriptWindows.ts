import { AiRole } from "@agent-harness/core/Authoring";
import { CONTEXT_COMPACTED_EXTENSION, REPAIR_REQUESTED_EXTENSION, SUMMARIZED_EXTENSION, SUMMARY_FAILED_EXTENSION, WORK_BOUNDARY_EXTENSION } from "@agent-harness/protocol/TranscriptMessages";

import { SeparatorKind, separatorsOfTurn } from "../Separators";
import { hiddenMessageIds, isShownMessage } from "../TranscriptVisibility";
import type { SessionMessage, SessionToolCall, SessionTurn } from "../records";
import type { TranscriptTurn } from "./SessionReads";
import type { SessionEnv } from "./Support";

/** What the stored text of a step record that shapes the transcript contains. A superset: the role is checked after the read. */
const RECORD_NEEDLES = [SUMMARIZED_EXTENSION, CONTEXT_COMPACTED_EXTENSION, SUMMARY_FAILED_EXTENSION, REPAIR_REQUESTED_EXTENSION, WORK_BOUNDARY_EXTENSION].map((type) => `"type":"${type}"`);
/** How many messages from the start of a turn are searched for the message that opens it. */
const OPENING_PROBE = 8;
/** How many messages are probed at a time for the first shown one after a compaction. */
const PROBE = 4;

export type WindowOptions = {
  readonly limit: number;
  /** Only messages below this sequence; null reads the newest. */
  readonly beforeSequence: number | null;
  /** Also send the message that opened the turn, outside the limit. */
  readonly withOpening: boolean;
};

type Parts = {
  readonly turn: SessionTurn;
  /** Records, neighbours and the page: what the separators are placed by. */
  readonly context: Map<string, SessionMessage>;
  readonly records: SessionMessage[];
  hidden: ReadonlySet<string>;
  opening: SessionMessage | null;
  page: SessionMessage[];
  older: number | null;
};

const fieldOf = (entry: SessionMessage, types: readonly string[], field: string): unknown[] =>
  entry.message.content.flatMap((part) => {
    const ext = part as unknown as Readonly<Record<string, unknown>>;
    return part.kind === "extension" && types.includes(String(ext["type"])) ? [ext[field]] : [];
  });

const range = (from: number, length: number): number[] => Array.from({ length }, (_, index) => from + index);

/** The newest `limit` shown messages of each turn below `beforeSequence`, and whether an older one is left. */
async function newestShown(env: SessionEnv, parts: ReadonlyMap<string, Parts>, options: WindowOptions): Promise<void> {
  // Step records sit between the messages, so a round reads about twice the limit; a turn that needs more reads again.
  const batch = options.limit * 2 + PROBE;
  const found = new Map<string, SessionMessage[]>([...parts.keys()].map((id) => [id, []]));
  let pending = [...parts.keys()].map((turnId) => ({ turnId, before: options.beforeSequence }));
  while (pending.length > 0) {
    const rows = new Map<string, SessionMessage[]>(pending.map((one) => [one.turnId, []]));
    for (const row of await env.uow.messages.newestOfTurns(pending, batch)) rows.get(row.turnId)?.push(row);
    const next: typeof pending = [];
    for (const [turnId, read] of rows) {
      const one = parts.get(turnId)!;
      const held = found.get(turnId)!;
      for (let at = read.length - 1; at >= 0 && held.length <= options.limit; at -= 1) {
        const entry = read[at]!;
        if (isShownMessage(entry, one.hidden) && !(options.withOpening && entry.id === one.opening?.id)) held.push(entry);
      }
      if (held.length <= options.limit && read.length === batch) next.push({ turnId, before: read[0]!.sequence });
    }
    pending = next;
  }
  for (const [turnId, one] of parts) {
    const held = found.get(turnId)!;
    one.page = held.slice(0, options.limit).reverse();
    one.older = held.length > options.limit ? one.page[0]!.sequence : null;
  }
}

async function byIds(env: SessionEnv, wanted: ReadonlyMap<string, ReadonlySet<string>>): Promise<readonly SessionMessage[]> {
  const turns = [...wanted].map(([turnId, set]) => ({ turnId, ids: [...set] })).filter((one) => one.ids.length > 0);
  return turns.length === 0 ? [] : await env.uow.messages.byIds(turns);
}

/** Reads the first shown message after each compaction point, so its line keeps its place when that lies outside the page. */
async function followers(env: SessionEnv, parts: ReadonlyMap<string, Parts>, points: readonly { readonly turnId: string; readonly from: number }[]): Promise<void> {
  let pending = [...points];
  while (pending.length > 0) {
    const wanted = new Map<string, Set<number>>();
    for (const one of pending) wanted.set(one.turnId, new Set([...(wanted.get(one.turnId) ?? []), ...range(one.from, PROBE)]));
    const read = new Map<string, SessionMessage>();
    for (const row of await env.uow.messages.bySequences([...wanted].map(([turnId, sequences]) => ({ turnId, sequences: [...sequences] })))) {
      read.set(`${row.turnId} ${row.sequence}`, row);
    }
    pending = pending.flatMap((one) => {
      const held = parts.get(one.turnId)!;
      for (const sequence of range(one.from, PROBE)) {
        const row = read.get(`${one.turnId} ${sequence}`);
        if (row === undefined) return [];
        if (isShownMessage(row, held.hidden)) {
          held.context.set(row.id, row);
          return [];
        }
      }
      return [{ turnId: one.turnId, from: one.from + PROBE }];
    });
  }
}

/**
 * Part of each turn: the newest messages, in reading order, for a fixed number of reads whatever the turns hold.
 * `messages` also holds the records and neighbours the separators are placed by; only `window.messageIds` are the page.
 */
export async function transcriptWindows(env: SessionEnv, turns: readonly SessionTurn[], options: WindowOptions): Promise<TranscriptTurn[]> {
  if (turns.length === 0) return [];
  const ids = turns.map((turn) => turn.id);
  const parts = new Map<string, Parts>(turns.map((turn) => [turn.id, { turn, context: new Map(), records: [], hidden: new Set(), opening: null, page: [], older: null }]));
  for (const row of await env.uow.messages.mentioning(ids, RECORD_NEEDLES)) {
    if (!row.message.role.sent) parts.get(row.turnId)?.records.push(row);
  }
  const repaired = [...parts.values()]
    .map((one) => ({ turnId: one.turn.id, ids: one.records.flatMap((entry) => fieldOf(entry, [REPAIR_REQUESTED_EXTENSION], "toolUseIds").flat() as string[]) }))
    .filter((one) => one.ids.length > 0);
  const repairCalls = repaired.length === 0 ? [] : await env.uow.toolCalls.byToolUseIdsOfTurns(repaired);
  for (const one of parts.values()) {
    one.hidden = hiddenMessageIds(one.records, repairCalls.filter((call) => call.turnId === one.turn.id));
  }
  if (options.withOpening) {
    for (const row of await env.uow.messages.bySequences(ids.map((turnId) => ({ turnId, sequences: range(0, OPENING_PROBE) })))) {
      const one = parts.get(row.turnId)!;
      if (one.opening === null && row.message.role === AiRole.USER && isShownMessage(row, one.hidden)) one.opening = row;
    }
  }
  await newestShown(env, parts, options);

  const named = new Map<string, ReadonlySet<string>>();
  for (const one of parts.values()) {
    const summaries = [
      ...one.records.flatMap((entry) => fieldOf(entry, [SUMMARIZED_EXTENSION], "summaryMessageId")),
      ...separatorsOfTurn(one.turn).flatMap((separator) => (separator.kind === SeparatorKind.Compacted ? [separator.summaryMessageId] : [])),
    ];
    named.set(one.turn.id, new Set(summaries.filter((id): id is string => typeof id === "string" && id !== "")));
  }
  const summaryRows = await byIds(env, named);
  for (const row of summaryRows) parts.get(row.turnId)!.context.set(row.id, row);
  const marks = [...parts.values()].flatMap((one) =>
    one.records.filter((entry) => fieldOf(entry, [SUMMARIZED_EXTENSION, CONTEXT_COMPACTED_EXTENSION, SUMMARY_FAILED_EXTENSION], "type").length > 0),
  );
  await followers(env, parts, [...marks, ...summaryRows].map((entry) => ({ turnId: entry.turnId, from: entry.sequence + 1 })));

  const used = new Map<string, ReadonlySet<string>>();
  for (const one of parts.values()) {
    if (one.opening !== null && !one.page.some((entry) => entry.id === one.opening!.id)) one.page.unshift(one.opening);
    one.page.sort((a, b) => a.sequence - b.sequence);
    for (const entry of [...one.records, ...one.page]) one.context.set(entry.id, entry);
    used.set(one.turn.id, new Set(one.page.flatMap((entry) => entry.message.content.flatMap((part) => (part.kind === "tool_use" || part.kind === "tool_result" ? [part.toolUseId] : [])))));
  }
  const wanted = [...used].map(([turnId, set]) => ({ turnId, ids: [...set] })).filter((one) => one.ids.length > 0);
  const pageCalls = wanted.length === 0 ? [] : await env.uow.toolCalls.byToolUseIdsOfTurns(wanted);
  // A call on this page whose result message is on a newer one: read it, so a lean view knows the message repeats the result.
  const results = new Map<string, Set<string>>();
  for (const call of pageCalls) {
    const id = call.call.resultMessageId;
    if (id !== null && !parts.get(call.turnId)!.context.has(id)) results.set(call.turnId, (results.get(call.turnId) ?? new Set()).add(id));
  }
  for (const row of await byIds(env, results)) parts.get(row.turnId)!.context.set(row.id, row);

  return [...parts.values()].map((one) => {
    const calls = new Map<string, SessionToolCall>();
    for (const call of [...pageCalls, ...repairCalls]) if (call.turnId === one.turn.id) calls.set(call.callId, call);
    return {
      turn: one.turn,
      messages: [...one.context.values()].sort((a, b) => a.sequence - b.sequence),
      toolCalls: [...calls.values()].sort((a, b) => (a.callId < b.callId ? -1 : a.callId > b.callId ? 1 : 0)),
      separators: separatorsOfTurn(one.turn),
      window: { messageIds: one.page.map((entry) => entry.id), olderBeforeSequence: one.older },
    };
  });
}
