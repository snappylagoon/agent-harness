import type { AiCliEvent } from "@agent-harness/agent/harness/cli/Events";
import { AiStopReason, AiUsageSchema } from "@agent-harness/core";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import { AiReasoningSchema, AiTextSchema, AiToolUseSchema } from "@agent-harness/core/Messages";
import { AGHA_MCP_SERVER, mcpToolName } from "@agent-harness/core/McpNames";

import {
  CodexItemStatus,
  CodexItemType,
  CodexNotification,
  CodexQuietNotification,
  CodexTool,
  CodexTurnStatus,
} from "./Protocol";

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rowOf(value: unknown): Row {
  return isRow(value) ? value : {};
}

function text(value: unknown): string {
  return value === undefined || value === null || value === false || value === 0 ? "" : String(value);
}

function num(value: unknown): number {
  return Number(value ?? 0) || 0;
}

const QUIET: ReadonlySet<string> = new Set(Object.values(CodexQuietNotification));

/** Codex's `inputTokens` counts what was cached; ours keeps the two apart. */
export function usageOf(raw: Row): AiUsage {
  const input = num(raw.inputTokens);
  const cached = num(raw.cachedInputTokens);
  return AiUsageSchema.parse({
    inputTokens: Math.max(0, input - cached),
    outputTokens: num(raw.outputTokens),
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  });
}

function addUsage(a: AiUsage, b: AiUsage): AiUsage {
  return AiUsageSchema.parse({
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  });
}

/** What a change of a `fileChange` item is: a word, or an object with a `type`. */
function kindOf(value: unknown): string {
  return isRow(value) ? text(value.type) : text(value);
}

/**
 * One turn's notifications, read into what the normaliser takes (`AiCliEvent`). It keeps the little a turn needs: the message
 * being built (reasoning, text and the calls after it are one message), the calls shown, the last thing said, the usage so far.
 * A notification in, events out; nothing here does I/O.
 *
 * | Notification | Events |
 * |---|---|
 * | `thread/started` | `init` (the thread id is the session id) |
 * | `item/agentMessage/delta` | `message_start` (once per message), `text_delta` |
 * | `item/reasoning/*Delta` | `message_start`, `reasoning_delta` |
 * | `item/completed` agentMessage / reasoning | `block` (text / reasoning) |
 * | `item/started` commandExecution / fileChange / mcpToolCall | `block` (tool `shell` / `apply_patch` / our plain tool name), `message_stop` |
 * | `item/completed` of those | `tool_result` (a call never started is shown first) |
 * | `thread/tokenUsage/updated` | none: `last` is added to the usage of the turn |
 * | `error` (will not retry) | `api_error`; (will retry) `unrecognised` |
 * | `turn/completed` completed | `message_end` (with the usage), `message_stop`, `result` |
 * | `turn/completed` failed | `api_error`, `result` (error); interrupted: nothing (the stop is the harness's) |
 */
export class CodexReader {
  private thread = "";
  private counter = 0;
  private message: string | null = null;
  private started = false;
  private readonly shown = new Set<string>();
  private readonly openCalls = new Set<string>();
  private readonly deferred: { readonly method: string; readonly params: Row }[] = [];
  private lastText = "";
  private turns = 0;
  private usage: AiUsage = AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 });

  /** `server` is the name our MCP server has for Codex: its tools are told by their plain names. */
  constructor(private readonly server: string = AGHA_MCP_SERVER) {}

  /** One line the harness put in the inbox: `{ "method": ..., "params": ... }`. */
  parse(line: string): AiCliEvent[] {
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      return [{ type: "unrecognised", line, why: "not JSON" }];
    }
    if (!isRow(row) || typeof row.method !== "string") {
      return [{ type: "unrecognised", line, why: "no method" }];
    }
    const events = this.read(row.method, rowOf(row.params));
    return events ?? [{ type: "unrecognised", line, why: `unknown notification '${row.method}'` }];
  }

  /** The events one notification carries, or `null` for one this reader does not know. */
  read(method: string, params: Row): AiCliEvent[] | null {
    if (this.openCalls.size > 0) {
      if (method === CodexNotification.TurnCompleted) {
        // The turn is ending: release any remaining queued notifications before closing the turn.
        const out = this.drainAll();
        const end = this.readNow(method, params) ?? [];
        return [...out, ...end];
      }
      if (this.shouldDefer(method, params)) {
        this.deferred.push({ method, params });
        return [];
      }
    }
    const events = this.readNow(method, params);
    if (events === null) return null;
    if (this.deferred.length === 0) return events;
    return [...events, ...this.drainReady()];
  }

  /** Whether `method` would start a new message or tool call while another tool call is still open. */
  private shouldDefer(method: string, params: Row): boolean {
    switch (method) {
      case CodexNotification.AgentMessageDelta:
      case CodexNotification.ReasoningSummaryTextDelta:
      case CodexNotification.ReasoningTextDelta:
      case CodexNotification.ItemStarted:
        return true;
      case CodexNotification.ItemCompleted: {
        const item = rowOf(params.item);
        const id = text(item.id);
        return !this.openCalls.has(id);
      }
      default:
        return false;
    }
  }

  /** Drain queued notifications as long as either no call is open or a queued completion closes an open call. */
  private drainReady(): AiCliEvent[] {
    const out: AiCliEvent[] = [];
    while (this.deferred.length > 0) {
      if (this.openCalls.size === 0) {
        const next = this.deferred.shift()!;
        out.push(...(this.readNow(next.method, next.params) ?? []));
        continue;
      }
      const readyIdx = this.deferred.findIndex(
        (entry) =>
          entry.method === CodexNotification.ItemCompleted &&
          this.openCalls.has(text(rowOf(entry.params.item).id)),
      );
      if (readyIdx === -1) break;
      const [ready] = this.deferred.splice(readyIdx, 1);
      out.push(...(this.readNow(ready!.method, ready!.params) ?? []));
    }
    return out;
  }

  /** Drain every remaining queued notification when the turn ends. */
  private drainAll(): AiCliEvent[] {
    this.openCalls.clear();
    const out: AiCliEvent[] = [];
    while (this.deferred.length > 0) {
      const next = this.deferred.shift()!;
      out.push(...(this.readNow(next.method, next.params) ?? []));
      if (this.openCalls.size > 0) {
        out.push(...this.drainReady());
        this.openCalls.clear();
      }
    }
    return out;
  }

  private readNow(method: string, params: Row): AiCliEvent[] | null {
    switch (method) {
      case CodexNotification.ThreadStarted: {
        const thread = text(rowOf(params.thread).id);
        if (thread === "") return [];
        this.thread = thread;
        return [{ type: "init", sessionId: thread, model: null, version: null, permissionMode: null }];
      }
      case CodexNotification.TurnStarted:
      case CodexNotification.ReasoningSummaryPartAdded:
        return [];
      case CodexNotification.AgentMessageDelta: {
        const delta = text(params.delta);
        return delta === "" ? [] : [...this.begin(), { type: "text_delta", text: delta }];
      }
      case CodexNotification.ReasoningSummaryTextDelta:
      case CodexNotification.ReasoningTextDelta: {
        const delta = text(params.delta);
        return delta === "" ? [] : [...this.begin(), { type: "reasoning_delta", text: delta }];
      }
      case CodexNotification.TokenUsageUpdated: {
        this.usage = addUsage(this.usage, usageOf(rowOf(rowOf(params.tokenUsage).last)));
        return [];
      }
      case CodexNotification.ThreadNameUpdated: {
        const title = (text(params.threadName) || text(params.name) || text(params.title)).trim();
        return title === "" ? [] : [{ type: "session_title", title }];
      }
      case CodexNotification.Error: {
        const message = text(rowOf(params.error).message) || "the server reported an error";
        if (params.willRetry === true) {
          return [{ type: "unrecognised", line: JSON.stringify({ method, params }), why: `error, retrying: ${message}` }];
        }
        return [{ type: "api_error", message }];
      }
      case CodexNotification.ItemStarted:
      case CodexNotification.ItemCompleted:
        return this.item(method === CodexNotification.ItemCompleted, rowOf(params.item), method, params);
      case CodexNotification.TurnCompleted:
        return this.completed(rowOf(params.turn));
      default:
        return QUIET.has(method) ? [] : null;
    }
  }

  // ── a message ───────────────────────────────────────────────────────────────

  /** The id of the model message being built. */
  private current(): string {
    if (this.message === null) {
      this.counter += 1;
      this.message = `${this.thread || "codex"}-m${this.counter}`;
      this.started = false;
    }
    return this.message;
  }

  /** The start of the streamed message, once: a delta is shown only inside one. */
  private begin(): AiCliEvent[] {
    const messageId = this.current();
    if (this.started) return [];
    this.started = true;
    return [{ type: "message_start", messageId }];
  }

  // ── the end of a turn ───────────────────────────────────────────────────────

  private completed(turn: Row): AiCliEvent[] {
    const status = text(turn.status);
    const events: AiCliEvent[] = [];
    if (status === CodexTurnStatus.Interrupted) {
      // stopped by us (a deadline or a cancel): the harness's stop says why, so there is no result of the CLI's
      this.message = null;
      return events;
    }
    if (this.message !== null) {
      events.push({ type: "message_end", stopReason: AiStopReason.EndTurn, usage: this.usage }, { type: "message_stop" });
      this.message = null;
    }
    if (status === CodexTurnStatus.Failed) {
      const message = text(rowOf(turn.error).message) || "the turn failed";
      events.push(
        { type: "api_error", message },
        { type: "result", isError: true, kind: "turn_failed", text: message, turns: this.turns, sessionId: this.thread || null },
      );
      return events;
    }
    events.push({
      type: "result",
      isError: false,
      kind: "completed",
      text: this.lastText,
      turns: this.turns,
      sessionId: this.thread || null,
    });
    return events;
  }

  // ── items ───────────────────────────────────────────────────────────────────

  private item(done: boolean, item: Row, method: string, params: Row): AiCliEvent[] | null {
    const id = text(item.id);
    switch (item.type) {
      case CodexItemType.AgentMessage: {
        const said = text(item.text);
        if (!done) return [];
        this.lastText = said || this.lastText;
        return said ? [{ type: "block", messageId: this.current(), part: AiTextSchema.parse({ text: said }) }] : [];
      }
      case CodexItemType.Reasoning: {
        if (!done) return [];
        const parts = [item.summary, item.content].flatMap((list) => (Array.isArray(list) ? list.map(text) : []));
        const said = parts.filter((part) => part !== "").join("\n");
        return said ? [{ type: "block", messageId: this.current(), part: AiReasoningSchema.parse({ text: said }) }] : [];
      }
      case CodexItemType.CommandExecution:
        return this.call(done, id, CodexTool.Shell, { command: text(item.command) }, () => ({
          output: text(item.aggregatedOutput),
          isError: item.status === CodexItemStatus.Failed || item.status === CodexItemStatus.Declined || (typeof item.exitCode === "number" && item.exitCode !== 0),
        }));
      case CodexItemType.FileChange: {
        const changes = Array.isArray(item.changes) ? item.changes.map(rowOf) : [];
        const input = { changes: changes.map((change) => ({ path: text(change.path), kind: kindOf(change.kind) })) };
        return this.call(done, id, CodexTool.ApplyPatch, input, () => ({
          output: changes.map((change) => `${kindOf(change.kind)} ${text(change.path)}`).join("\n"),
          isError: item.status === CodexItemStatus.Failed || item.status === CodexItemStatus.Declined,
        }));
      }
      case CodexItemType.McpToolCall: {
        const name = text(item.server) === this.server ? text(item.tool) : mcpToolName(text(item.server), text(item.tool));
        return this.call(done, id, name, rowOf(item.arguments), () => {
          const error = rowOf(item.error);
          const content = Array.isArray(rowOf(item.result).content) ? (rowOf(item.result).content as unknown[]) : [];
          const output = content.map((part) => text(rowOf(part).text)).filter((part) => part).join("\n");
          return { output: text(error.message) || output, isError: item.status === CodexItemStatus.Failed || !!error.message };
        });
      }
      default:
        // an item kind of the CLI's own that a turn does not need (a user message, a plan, a web search) is kept as unrecognised
        return item.type === "userMessage" ? [] : [{ type: "unrecognised", line: JSON.stringify({ method, params }), why: `unknown item '${text(item.type)}'` }];
    }
  }

  /**
   * One tool call of the CLI: shown whole when it starts (the message it is in is complete: it can ask for nothing more), and
   * ended by its result. A call whose start was never seen is shown just before its result.
   */
  private call(
    done: boolean,
    id: string,
    name: string,
    input: Row,
    result: () => { readonly output: string; readonly isError: boolean },
  ): AiCliEvent[] {
    const events: AiCliEvent[] = [];
    if (!this.shown.has(id)) {
      this.shown.add(id);
      this.turns += 1;
      events.push({ type: "block", messageId: this.current(), part: AiToolUseSchema.parse({ toolUseId: id, name, input }) });
      events.push({ type: "message_stop" });
      this.message = null;
      if (!done) {
        this.openCalls.add(id);
      }
    }
    if (done) {
      this.openCalls.delete(id);
      const outcome = result();
      events.push({ type: "tool_result", toolUseId: id, output: outcome.output, isError: outcome.isError });
    }
    return events;
  }
}
