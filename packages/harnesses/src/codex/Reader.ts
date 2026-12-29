import type { AiCliEvent } from "@agent-harness/agent/Authoring";
import { AiStopReason, AiUsageSchema, shown, textDeltaPhaseOf } from "@agent-harness/core/Authoring";
import type { TextDeltaPhase } from "@agent-harness/core/Authoring";
import type { AiContextMeasurement, AiUsage } from "@agent-harness/core/Authoring";
import { AiReasoningSchema, AiTextSchema, AiToolUseSchema } from "@agent-harness/core/Authoring";
import { AGHA_MCP_SERVER, mcpToolName } from "@agent-harness/core/Authoring";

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

type Totals = { readonly input: number; readonly cached: number; readonly output: number };

/** The thread's cumulative token counts of a `thread/tokenUsage/updated`; null when the payload has no `total`. */
function totalsOf(raw: Row): Totals | null {
  const fields = ["inputTokens", "cachedInputTokens", "outputTokens", "totalTokens"];
  if (!fields.some((field) => typeof raw[field] === "number")) {
    return null;
  }
  return { input: num(raw.inputTokens), cached: num(raw.cachedInputTokens), output: num(raw.outputTokens) };
}

/** The latest request's prompt size (cached input counted once) and the window Codex reports with it. */
function contextOf(tokenUsage: Row, last: Row, thread: string | null, fallbackThread: string): AiContextMeasurement | null {
  const input = num(last.inputTokens);
  const output = num(last.outputTokens);
  const cached = num(last.cachedInputTokens);
  if (input <= 0 && output <= 0 && cached <= 0) {
    return null;
  }
  const rawWindow = tokenUsage.modelContextWindow;
  const windowTokens = typeof rawWindow === "number" && Number.isSafeInteger(rawWindow) && rawWindow > 0 ? rawWindow : null;
  return {
    inputTokens: input,
    windowTokens,
    route: null,
    harnessSessionId: thread !== null && thread !== "" ? thread : fallbackThread !== "" ? fallbackThread : null,
  };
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
  private readonly compactions = new Set<string>();
  private compacting: { id: string; before: number | null; after?: number } | null = null;
  private spent: number | null = null;
  private used: number | null = null;
  private counter = 0;
  private message: string | null = null;
  private started = false;
  private readonly textItems = new Map<string, number>();
  /**
   * The phase an `agentMessage` item was opened with (`item/started` or its first delta), keyed by item id.
   * Every delta of the item carries it; it is dropped when the item completes and for a new message, so it never
   * leaks to another item, a later turn or another message.
   */
  private readonly textPhases = new Map<string, TextDeltaPhase>();
  private readonly shown = new Set<string>();
  private readonly openCalls = new Set<string>();
  private readonly fileChangeOutput = new Map<string, string>();
  private readonly deferred: { readonly method: string; readonly params: Row }[] = [];
  private lastText = "";
  private turns = 0;
  private usage: AiUsage = AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 });
  private total: Totals | null = null;
  private totalThread: string | null = null;
  private lastUsage = "";
  private context: AiContextMeasurement | null = null;

  constructor(
    private readonly server: string = AGHA_MCP_SERVER,
    private readonly turnId: string | null = null,
  ) {}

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
    if (this.thread && params.threadId && params.threadId !== this.thread) return [];
    // A compaction boundary must stay ordered with usage even when tool output is deferred.
    const compaction = rowOf(params.item).type === CodexItemType.ContextCompaction;
    if (method === CodexNotification.ItemStarted && compaction) {
      const id = text(rowOf(params.item).id);
      if (this.compacting?.id === id || (id && this.compactions.has("item:" + id))) return [];
      this.compacting = { id, before: this.used };
      return [{ type: "runtime", update: { kind: "compacting" } }];
    }
    if (method === CodexNotification.ThreadCompacted || (method === CodexNotification.ItemCompleted && compaction)) {
      // Older servers also send thread/compacted for the same turn.
      const turn = text(params.turnId);
      const item = text(rowOf(params.item).id) || this.compacting?.id;
      if (item && this.compactions.has("item:" + item)) return [];
      if (!this.compacting && turn && this.compactions.has("turn:" + turn)) return [];
      if (turn) this.compactions.add("turn:" + turn);
      if (item) this.compactions.add("item:" + item);
      const before = this.compacting?.before ?? this.used;
      const after = this.compacting?.after;
      this.compacting = null;
      this.context = null;
      this.used = after ?? null;
      return [{ type: "runtime", update: { kind: "compacted", before, ...(after === undefined ? {} : { after }) } }];
    }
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
        const phase = this.phaseOfDelta(itemId, params);
        return [...events, { type: "text_delta", text: delta, index, ...(phase === null ? {} : { phase }) }];
      }
      case CodexNotification.ReasoningSummaryTextDelta:
      case CodexNotification.ReasoningTextDelta: {
        const delta = text(params.delta);
        return delta === "" ? [] : [...this.begin(), { type: "reasoning_delta", text: delta }];
      }
      case CodexNotification.ModelRerouted:
      case CodexNotification.ThreadSettingsUpdated: {
        const settings = rowOf(params.threadSettings);
        const model = text(params.toModel) || text(settings.model);
        const reasoning = settings.effort;
        if (!model && typeof reasoning !== "string" && reasoning !== null) return [];
        return [{ type: "runtime", update: { kind: "settings", ...(model ? { model } : {}),
          ...(typeof reasoning === "string" || reasoning === null ? { reasoning } : {}) } }];
      }
      case CodexNotification.TokenUsageUpdated: {
        const tokenUsage = rowOf(params.tokenUsage);
        const last = rowOf(tokenUsage.last);
        const thread = text(params.threadId);
        this.addBilling(totalsOf(rowOf(tokenUsage.total)), last, thread);
        const spent = rowOf(tokenUsage.total).totalTokens;
        const previous = this.spent;
        if (typeof spent === "number" && Number.isSafeInteger(spent) && spent >= 0) this.spent = spent;
        if (this.compacting) {
          // A compaction can spend tokens on a summary. The subsequent
          // context restatement changes last.totalTokens without new spend.
          const size = last.totalTokens;
          if (typeof size === "number" && Number.isSafeInteger(size) && size > 0) {
            if (previous !== null && spent === previous) this.compacting.after = size;
            else delete this.compacting.after;
          }
          return [];
        }
        const measured = contextOf(tokenUsage, last, thread === "" ? null : thread, this.thread);
        if (measured !== null) {
          this.context = measured;
        }
        // last.totalTokens includes output. Keep prompt-only accounting on message_end.
        const used = typeof last.totalTokens === "number" && Number.isSafeInteger(last.totalTokens) && last.totalTokens > 0
          ? last.totalTokens : measured?.inputTokens ?? 0;
        const window = num(tokenUsage.modelContextWindow);
        if (!Number.isSafeInteger(used) || used <= 0) return [];
        this.used = used;
        return [{ type: "runtime", update: { kind: "usage", used, window: Number.isSafeInteger(window) && window > 0 ? window : null } }];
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


  /** The phase of an `agentMessage` delta: reported on the delta itself, else fixed when the item opened. */
  private phaseOfDelta(itemId: string, params: Row): TextDeltaPhase | null {
    if (itemId === "") {
      return textDeltaPhaseOf(params.phase);
    }
    const known = this.textPhases.get(itemId) ?? null;
    const reported = textDeltaPhaseOf(params.phase);
    if (reported !== null) {
      if (known === null) {
        this.textPhases.set(itemId, reported);
      }
      return reported;
    }
    return known;
  }

  private current(): string {
    if (this.message === null) {
      this.counter += 1;
      const turn = this.turnId === null ? "" : `-${this.turnId}`;
      this.message = `${this.thread || "codex"}${turn}-m${this.counter}`;
      this.started = false;
      this.textItems.clear();
    }
    return this.message;
  }

  /** A message is over: nothing an item of it said about its phase carries into the next message. */
  private close(): void {
    this.message = null;
    this.textPhases.clear();
  }

  /**
   * Turns are billed by the growth of the thread's cumulative `total`, so a repeated notification with the same
   * counts bills nothing twice. Without a `total` (older servers, fixtures) each new `last` is added once.
   */
  private addBilling(total: Totals | null, last: Row, thread: string): void {
    if (total !== null) {
      const known = this.total !== null && this.totalThread === thread;
      const before = known ? (this.total as Totals) : { input: 0, cached: 0, output: 0 };
      const delta = {
        input: Math.max(0, total.input - before.input),
        cached: Math.max(0, total.cached - before.cached),
        output: Math.max(0, total.output - before.output),
      };
      this.total = total;
      this.totalThread = thread;
      if (delta.input > 0 || delta.cached > 0 || delta.output > 0) {
        this.usage = addUsage(this.usage, usageOf({ inputTokens: delta.input, cachedInputTokens: delta.cached, outputTokens: delta.output }));
      }
      return;
    }
    if (Object.keys(last).length === 0) {
      return;
    }
    const raw = JSON.stringify(last);
    if (raw === this.lastUsage) {
      return;
    }
    this.lastUsage = raw;
    this.usage = addUsage(this.usage, usageOf(last));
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
      this.close();
      return events;
    }
    if (this.message !== null) {
      events.push({ type: "message_end", stopReason: AiStopReason.EndTurn, usage: this.usage, context: this.context }, { type: "message_stop" });
    }
    // An item that only started (no delta, so no message opened) still leaves its phase behind: clear it always.
    this.close();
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
      case CodexItemType.ContextCompaction:
        return [];
      case CodexItemType.AgentMessage: {
        const said = text(item.text);
        if (!done) {
          // A new assistant item starts a new message. Flush prior text before its deltas,
          // so a delivered steer can sit between the two messages in the transcript.
          const boundary: AiCliEvent[] = [];
          if (this.message !== null && this.textItems.size > 0 && !this.textItems.has(id)) {
            boundary.push({ type: "message_stop" });
            this.close();
          }
          // The item's phase belongs to this item alone and is forgotten when it completes.
          const phase = textDeltaPhaseOf(item.phase);
          if (id !== "" && phase !== null && !this.textPhases.has(id)) {
            this.textPhases.set(id, phase);
          }
          return boundary;
        }
        if (id !== "") {
          this.textPhases.delete(id);
        }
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
      this.close();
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
