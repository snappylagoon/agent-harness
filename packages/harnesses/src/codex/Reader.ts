import type { AiCliEvent } from "@agent-harness/agent/harness/cli/Events";
import { AiStopReason, AiUsageSchema, shown } from "@agent-harness/core";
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

function kindOf(value: unknown): string {
  return isRow(value) ? text(value.type) : text(value);
}

const FILE_CHANGE_DIFF_CHARS = 4_000;
const FILE_CHANGE_OUTPUT_CHARS = 12_000;

function fileChangeResult(item: Row, changes: readonly Row[], streamed: string): { readonly output: string; readonly isError: boolean } {
  const status = text(item.status);
  const isError = status === CodexItemStatus.Failed || status === CodexItemStatus.Declined;
  const lines = changes.map((change) => `${kindOf(change.kind)} ${text(change.path)}`);
  if (isError) lines.push(`status: ${status}`);
  const error = text(rowOf(item.error).message);
  if (error !== "") lines.push(`error: ${error}`);
  const output = text(item.output);
  const delta = streamed !== "" && (output === "" || !output.includes(streamed)) ? streamed : "";
  const native = [output, delta].filter((part) => part !== "");
  if (native.length > 0) lines.push(`output: ${native.join("\n")}`);
  for (const change of changes) {
    const diff = text(change.diff);
    if (diff !== "") lines.push(shown(diff, FILE_CHANGE_DIFF_CHARS));
  }
  return { output: shown(lines.join("\n"), FILE_CHANGE_OUTPUT_CHARS), isError };
}

export class CodexReader {
  private thread = "";
  private counter = 0;
  private message: string | null = null;
  private started = false;
  private readonly textItems = new Map<string, number>();
  private readonly shown = new Set<string>();
  private readonly openCalls = new Set<string>();
  private readonly fileChangeOutput = new Map<string, string>();
  private readonly deferred: { readonly method: string; readonly params: Row }[] = [];
  private lastText = "";
  private turns = 0;
  private usage: AiUsage = AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 });

  constructor(private readonly server: string = AGHA_MCP_SERVER) {}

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

  read(method: string, params: Row): AiCliEvent[] | null {
    if (this.openCalls.size > 0) {
      if (method === CodexNotification.TurnCompleted) {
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
        if (delta === "") return [];
        const events = this.begin();
        const itemId = text(params.itemId);
        const index = this.textItems.get(itemId) ?? this.textItems.size;
        this.textItems.set(itemId, index);
        return [...events, { type: "text_delta", text: delta, index }];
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
      case CodexNotification.FileChangeOutputDelta: {
        const itemId = text(params.itemId);
        const delta = text(params.delta);
        if (itemId !== "" && delta !== "") {
          this.fileChangeOutput.set(itemId, (this.fileChangeOutput.get(itemId) ?? "") + delta);
        }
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


  private current(): string {
    if (this.message === null) {
      this.counter += 1;
      this.message = `${this.thread || "codex"}-m${this.counter}`;
      this.started = false;
      this.textItems.clear();
    }
    return this.message;
  }

  private begin(): AiCliEvent[] {
    const messageId = this.current();
    if (this.started) return [];
    this.started = true;
    return [{ type: "message_start", messageId }];
  }


  private completed(turn: Row): AiCliEvent[] {
    const status = text(turn.status);
    this.fileChangeOutput.clear();
    const events: AiCliEvent[] = [];
    if (status === CodexTurnStatus.Interrupted) {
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
        return this.call(done, id, CodexTool.ApplyPatch, input, () => {
          const streamed = this.fileChangeOutput.get(id) ?? "";
          this.fileChangeOutput.delete(id);
          return fileChangeResult(item, changes, streamed);
        });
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
        return item.type === "userMessage" ? [] : [{ type: "unrecognised", line: JSON.stringify({ method, params }), why: `unknown item '${text(item.type)}'` }];
    }
  }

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
