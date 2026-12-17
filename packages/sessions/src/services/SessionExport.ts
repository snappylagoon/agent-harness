/**
 * `renderSessionExport`: a timeline's transcript as one document, for `/export` (the host writes it into the session's working folder).
 *
 * `markdown` is for a person to read, `json` for a program. Both hold, per turn, what the user said, what the assistant answered,
 * the tool calls (name and a short form of the arguments) with their results shortened, and a usage footer; the step records the
 * loop keeps (approvals, summaries' records, titles) and the model's reasoning are not part of it. Nothing leaves unredacted: every
 * string goes through the secrets redactor and the host's screen, the same two the trace and the stored free text go through.
 */

import { AiContentKind, TextSourceKind, aiIsNotePart, assertNever, aiMessageText } from "@agent-harness/core";
import type { AiCaller, AiMessage } from "@agent-harness/core";
import { SessionAction } from "../Access";
import type { SessionTurn } from "../records";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

/** The formats of an export (wire values). */
export const ExportFormat = { Markdown: "markdown", Json: "json" } as const;
export type ExportFormat = (typeof ExportFormat)[keyof typeof ExportFormat];

/** The longest a tool call's arguments and a tool result are shown. */
export const EXPORT_ARGUMENTS_CHARS = 200;
export const EXPORT_RESULT_CHARS = 400;

export type RenderSessionExportInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The branch; the session's active one when left out. */
  readonly timelineId?: string | null;
  readonly format: ExportFormat;
};

export type RenderSessionExportOutput = {
  readonly format: ExportFormat;
  readonly content: string;
  readonly title: string | null;
  readonly turns: number;
  /** When it was rendered (the environment's clock): the date in a file name. */
  readonly at: Date;
};

type ExportedMessage = {
  readonly role: string;
  readonly text: string;
  readonly toolCalls: readonly { readonly id: string; readonly name: string; readonly arguments: string }[];
  readonly toolResults: readonly { readonly id: string; readonly isError: boolean; readonly output: string }[];
};

type ExportedTurn = {
  readonly depth: number;
  readonly state: string;
  readonly model: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: string | null;
  readonly messages: readonly ExportedMessage[];
};

const shortened = (text: string, limit: number): string => (text.length <= limit ? text : `${text.slice(0, limit)}... [${text.length - limit} more characters]`);

/** The redaction every string of an export goes through: the secrets redactor, then the host's screen. */
function redaction(env: SessionEnv): (text: string) => string {
  return (text) => {
    const scrubbed = env.redactor === null ? text : env.redactor.scrub(text);
    return env.screen === null ? scrubbed : env.screen(scrubbed);
  };
}

function exportedMessage(message: AiMessage, redact: (text: string) => string): ExportedMessage | null {
  if (!message.role.sent) {
    return null;
  }
  const toolCalls: { id: string; name: string; arguments: string }[] = [];
  const toolResults: { id: string; isError: boolean; output: string }[] = [];
  const parts: string[] = [];
  for (const [index, part] of message.content.entries()) {
    switch (part.kind) {
      case AiContentKind.Text:
        if (part.source?.kind === TextSourceKind.Command) {
          // a command's expansion: the line typed for it, the part before, says it
        } else if (part.source?.kind === TextSourceKind.Skill) {
          // a skill body the host added: named, never repeated
          parts.push(`[Skill: ${part.source.name}]`);
        } else if (!aiIsNotePart(message, index)) {
          parts.push(part.text);
        }
        break;
      case AiContentKind.ToolUse:
        toolCalls.push({ id: part.toolUseId, name: part.name, arguments: redact(shortened(JSON.stringify(part.input), EXPORT_ARGUMENTS_CHARS)) });
        break;
      case AiContentKind.ToolResult:
        toolResults.push({ id: part.toolUseId, isError: part.isError, output: redact(shortened(part.output, EXPORT_RESULT_CHARS)) });
        break;
      case AiContentKind.Reasoning:
        break;
      case AiContentKind.File:
      case AiContentKind.Embedding:
      case AiContentKind.CachePoint:
      case AiContentKind.Extension:
        // an attachment: named by its kind, never embedded
        parts.push(`[${part.kind}]`);
        break;
      default:
        return assertNever(part, "content part");
    }
  }
  const text = redact(parts.join("\n\n").trim() === "" ? aiMessageText(message).trim() : parts.join("\n\n").trim());
  return text === "" && toolCalls.length === 0 && toolResults.length === 0 ? null : { role: message.role.value, text, toolCalls, toolResults };
}

function exportedTurn(turn: SessionTurn, messages: readonly AiMessage[], redact: (text: string) => string): ExportedTurn {
  return {
    depth: turn.depth,
    state: turn.state,
    model: turn.model,
    inputTokens: turn.inputTokens,
    outputTokens: turn.outputTokens,
    cacheReadTokens: turn.cacheReadTokens,
    cacheWriteTokens: turn.cacheWriteTokens,
    costUsd: turn.costUsd,
    messages: messages.flatMap((message) => {
      const made = exportedMessage(message, redact);
      return made === null ? [] : [made];
    }),
  };
}

const ROLE_LABEL: Readonly<Record<string, string>> = { user: "User", assistant: "Assistant", tool: "Tool", system: "System" };

function usageLine(turn: ExportedTurn): string {
  const cost = turn.costUsd === null ? "" : `, cost $${turn.costUsd}`;
  const model = turn.model === null ? "" : `, model ${turn.model}`;
  return `_Usage: ${turn.inputTokens} in, ${turn.outputTokens} out${cost}${model}_`;
}

function markdownOf(title: string | null, header: { readonly sessionId: string; readonly timelineId: string; readonly at: string }, turns: readonly ExportedTurn[]): string {
  const lines: string[] = [`# ${title ?? "Conversation"}`, "", `- Session: ${header.sessionId}`, `- Branch: ${header.timelineId}`, `- Exported: ${header.at}`, `- Turns: ${turns.length}`, ""];
  for (const turn of turns) {
    lines.push("---", "", `## Turn ${turn.depth} (${turn.state})`, "");
    for (const message of turn.messages) {
      if (message.text !== "") {
        lines.push(`**${ROLE_LABEL[message.role] ?? message.role}**`, "", message.text, "");
      }
      for (const call of message.toolCalls) {
        lines.push(`> Tool call \`${call.name}\` ${call.arguments}`, "");
      }
      for (const result of message.toolResults) {
        lines.push(`> Tool result (${result.isError ? "error" : "ok"}): ${result.output.replaceAll("\n", " ")}`, "");
      }
    }
    lines.push(usageLine(turn), "");
  }
  const total = turns.reduce((sum, turn) => ({ input: sum.input + turn.inputTokens, output: sum.output + turn.outputTokens }), { input: 0, output: 0 });
  lines.push("---", "", `_Total: ${total.input} tokens in, ${total.output} out over ${turns.length} turns_`, "");
  return lines.join("\n");
}

function jsonOf(title: string | null, header: { readonly sessionId: string; readonly timelineId: string; readonly at: string }, turns: readonly ExportedTurn[]): string {
  return `${JSON.stringify(
    {
      session_id: header.sessionId,
      timeline_id: header.timelineId,
      title,
      exported_at: header.at,
      turns: turns.map((turn) => ({
        depth: turn.depth,
        state: turn.state,
        model: turn.model,
        usage: { input_tokens: turn.inputTokens, output_tokens: turn.outputTokens, cache_read_tokens: turn.cacheReadTokens, cache_write_tokens: turn.cacheWriteTokens, cost_usd: turn.costUsd },
        messages: turn.messages.map((message) => ({
          role: message.role,
          text: message.text,
          tool_calls: message.toolCalls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments })),
          tool_results: message.toolResults.map((result) => ({ id: result.id, is_error: result.isError, output: result.output })),
        })),
      })),
    },
    null,
    2,
  )}\n`;
}

export async function renderSessionExport(env: SessionEnv, input: RenderSessionExportInput): Promise<RenderSessionExportOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  const turns = await env.uow.turns.onTimeline(timeline.id);
  const stored = await env.uow.messages.ofTurns(turns.map((turn) => turn.id));
  const redact = redaction(env);
  const exported = turns.map((turn) =>
    exportedTurn(
      turn,
      hydrateOne(turn, stored),
      redact,
    ),
  );
  const title = session.title === null ? null : redact(session.title);
  const now = env.clock.now();
  const header = { sessionId: session.id, timelineId: timeline.id, at: now.toISOString() };
  switch (input.format) {
    case ExportFormat.Markdown:
      return { format: input.format, content: markdownOf(title, header, exported), title, turns: exported.length, at: now };
    case ExportFormat.Json:
      return { format: input.format, content: jsonOf(title, header, exported), title, turns: exported.length, at: now };
    default:
      return assertNever(input.format, "export format");
  }
}

/** The messages of one turn in order. (`hydrate` refuses a turn that has not ended: an export of a running turn shows what is stored so far.) */
function hydrateOne(turn: SessionTurn, stored: readonly { readonly turnId: string; readonly sequence: number; readonly message: AiMessage }[]): AiMessage[] {
  return stored
    .filter((row) => row.turnId === turn.id)
    .sort((a, b) => a.sequence - b.sequence)
    .map((row) => row.message);
}

