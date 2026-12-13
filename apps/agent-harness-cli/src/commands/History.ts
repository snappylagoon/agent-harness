import { ReadScope, TimelineScope } from "@agent-harness/protocol";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { shorten } from "../Format";

type Range = { from?: number; to?: number };
type Scope = (typeof ReadScope.options)[number];

const MAX_TURN_IDS = 100;

/** `a-b`, `a-`, `-b` or `a` into a range of whole numbers from `min`; a usage error otherwise. */
function rangeOf(name: string, value: string, min: number): Range {
  const bad = new UsageError(`--${name} is a-b, a-, -b or a, whole numbers from ${min}`);
  const match = /^(\d*)(-?)(\d*)$/.exec(value.trim());
  if (match === null || (match[1] === "" && match[3] === "")) {
    throw bad;
  }
  const [, left, dash, right] = match;
  if (dash === "" && right !== "") {
    throw bad;
  }
  const from = left === "" ? undefined : Number(left);
  const to = dash === "" ? from : right === "" ? undefined : Number(right);
  for (const n of [from, to]) {
    if (n !== undefined && n < min) {
      throw bad;
    }
  }
  if (from !== undefined && to !== undefined && from > to) {
    throw bad;
  }
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

type Target = { sessionId: string; turns?: Range; scope?: Scope; fileId?: string; units?: Range };

/** A session id, or a search hit path (`sessions/<id>/turns/<n>/first|last|summary`, `sessions/<id>/files/<file>/<unit>`). */
function targetOf(arg: string): Target {
  if (!arg.startsWith("sessions/")) {
    return { sessionId: arg };
  }
  const part = arg.split("/");
  const sessionId = part[1];
  const position = Number(part[3]);
  if (sessionId !== undefined && part[2] === "turns" && part.length === 5 && Number.isInteger(position) && position >= 1) {
    const kind = part[4];
    if (kind === "first" || kind === "last") {
      return { sessionId, turns: { from: position, to: position }, scope: "turn_edges" };
    }
    if (kind === "summary") {
      return { sessionId, turns: { from: position, to: position }, scope: "turn_summaries" };
    }
  }
  const unit = Number(part[4]);
  if (sessionId !== undefined && part[2] === "files" && part.length === 5 && part[3] !== "" && Number.isInteger(unit) && unit >= 0) {
    return { sessionId, scope: "file_units", fileId: part[3]!, units: { from: unit, to: unit } };
  }
  throw new UsageError(`not a session id or a hit path: ${arg}`);
}

type Part = { readonly kind: string; readonly [key: string]: unknown };

function partText(part: Part): string {
  switch (part.kind) {
    case "text":
      return String(part.text);
    case "tool_use":
      return `<tool_use ${String(part.name)} ${shorten(String(part.input), 120)}>`;
    case "tool_result":
      return `<tool_result${part.isError === true ? " ERROR" : ""} ${shorten(String(part.output), 160)}>`;
    case "reasoning":
      return `<reasoning ${String(part.chars)} chars>`;
    case "file":
      return `<file ${String(part.name ?? part.source)} ${String(part.mediaType)}>`;
    default:
      return `<${part.kind}>`;
  }
}

type Message = { readonly id: string; readonly role: string; readonly parts: readonly Part[]; readonly truncated: boolean; readonly edge?: string | undefined };

const messageLines = (label: string, messages: readonly Message[] | undefined): string[] =>
  (messages ?? []).map((m) => `  ${label}${m.edge === undefined ? "" : ` ${m.edge}`} [${m.id}] ${m.role}: ${m.parts.map(partText).join(" ")}${m.truncated ? " [cut]" : ""}`);

const summaryText = (summary: unknown): string => (typeof summary === "string" ? summary : JSON.stringify(summary));

const read: Command = {
  path: ["sessions", "read"],
  summary: "Read turns of a session as a model reads them (a session id, or a hit path from `agha search`)",
  usage: "<session-id | hit-path>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("turns", "string", "Turn positions from 1: a-b, a-, -b or a", { value: "<range>" }),
    flag("turn-id", "list", `Read these turns by id (repeatable, at most ${MAX_TURN_IDS}); not with --turns`, { value: "<turn-id>" }),
    flag("scope", "list", `What to read, ${ReadScope.options.join(", ")} (repeatable; default turn_edges; file_units stands alone)`, { value: "<scope>" }),
    flag("file", "string", "With file_units: the file to read", { value: "<file-id>" }),
    flag("units", "string", "With file_units: unit indexes from 0, a-b, a-, -b or a", { value: "<range>" }),
    flag("timeline", "string", `${TimelineScope.options.join(" or ")} (default active)`, { value: "<scope>" }),
    flag("limit", "number", "How many turns a page (1 to 100, default 20)", { value: "<n>" }),
    flag("max-chars", "number", "Characters a page (200 to 100000, default 20000)", { value: "<n>" }),
    flag("cursor", "string", "Continue after this cursor", { value: "<cursor>" }),
  ],
  examples: ["agha sessions read ses_1 --turns 2-4 --scope turn_full", "agha sessions read sessions/ses_1/turns/3/summary", "agha sessions read sessions/ses_1/files/fil_1/4"],
  async run(ctx) {
    const target = targetOf(ctx.args[0]!);
    const turnsFlag = ctx.flags.string("turns");
    const turnIds = ctx.flags.list("turn-id");
    if (turnsFlag !== undefined && turnIds.length > 0) {
      throw new UsageError("--turns and --turn-id are exclusive");
    }
    if (turnIds.length > MAX_TURN_IDS) {
      throw new UsageError(`--turn-id takes at most ${MAX_TURN_IDS} ids`);
    }
    const scopes = ctx.flags.list("scope").map((value) => {
      const scope = ReadScope.options.find((option) => option === value);
      if (scope === undefined) {
        throw new UsageError(`--scope is one of ${ReadScope.options.join(", ")}`);
      }
      return scope;
    });
    const fileId = ctx.flags.string("file") ?? target.fileId;
    const unitsFlag = ctx.flags.string("units");
    const units = unitsFlag === undefined ? target.units : rangeOf("units", unitsFlag, 0);
    const fileRead = scopes.length === 0 && (target.scope === "file_units" || fileId !== undefined || units !== undefined);
    const chosen: Scope[] = scopes.length > 0 ? scopes : [fileRead ? "file_units" : (target.scope ?? "turn_edges")];
    if (chosen.includes("file_units") && chosen.length > 1) {
      throw new UsageError("--scope file_units stands alone");
    }
    const timelineValue = ctx.flags.string("timeline");
    const timeline = timelineValue === undefined ? undefined : TimelineScope.options.find((option) => option === timelineValue);
    if (timelineValue !== undefined && timeline === undefined) {
      throw new UsageError(`--timeline is one of ${TimelineScope.options.join(", ")}`);
    }
    const turns = turnIds.length > 0 ? { ids: turnIds } : turnsFlag !== undefined ? rangeOf("turns", turnsFlag, 1) : target.turns;
    const limit = ctx.flags.number("limit");
    const maxChars = ctx.flags.number("max-chars");
    const cursor = ctx.flags.string("cursor");
    const result = await ctx.client.history.read({
      sessionId: target.sessionId,
      ...(turns === undefined ? {} : { turns }),
      scopes: chosen,
      ...(fileId === undefined ? {} : { fileId }),
      ...(units === undefined ? {} : { units }),
      ...(timeline === undefined ? {} : { timeline }),
      ...(limit === undefined ? {} : { limit }),
      ...(maxChars === undefined ? {} : { maxChars }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    ctx.print(result, () => {
      const lines: string[] = [];
      for (const turn of result.turns) {
        lines.push(`-- turn ${turn.position} ${turn.turnId}${turn.truncated ? " [cut]" : ""}`);
        lines.push(...messageLines("edge", turn.edges));
        if (turn.summary !== undefined && turn.summary !== null) {
          lines.push(`  summary: ${summaryText(turn.summary)}`);
        }
        for (const summary of turn.summaries ?? []) {
          lines.push(`  summary: ${summaryText(summary)}`);
        }
        lines.push(...messageLines("message", turn.messages));
        if (turn.messagesOmitted !== undefined && turn.messagesOmitted > 0) {
          lines.push(`  (${turn.messagesOmitted} messages left out)`);
        }
      }
      if (result.file !== undefined) {
        lines.push(`-- file ${result.file.fileId} ${result.file.name}`);
      }
      for (const unit of result.units ?? []) {
        lines.push(`  unit ${unit.unitIndex} (${unit.kind}) ${unit.label}${unit.truncated ? " [cut]" : ""}\n    ${unit.text}`);
      }
      if (lines.length === 0) {
        lines.push("nothing to read");
      }
      if (result.truncated) {
        lines.push(`truncated: ${result.chars} of ${result.maxChars} characters`);
      }
      return lines.join("\n");
    });
    if (!ctx.json) {
      if (result.notice !== undefined) {
        ctx.note(result.notice);
      }
      if (result.nextCursor !== null) {
        ctx.note(`more: --cursor ${result.nextCursor}`);
      }
    }
  },
};

/** The history commands. */
export const HISTORY_COMMANDS: readonly Command[] = [read];
