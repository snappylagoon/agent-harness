import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import type { AiCaller } from "@agent-harness/core/Caller";
import type { IHost } from "@agent-harness/host";
import { SessionTurnState } from "@agent-harness/sessions/records/index";

import type { JournalLine } from "../support/JournalVerifier";

/**
 * The pure helpers of the flagship test (G01): nonces, a bounded poll that says `STALE: <step>` instead of hanging, the approval answerer,
 * the turn driver, the pairing of tool calls in a journal, and the SKILL.md check. No model and no network: `FullFlowSteps.test.ts` holds them.
 */

const K = AiAgentEventKind;

// ── nonces ──────────────────────────────────────────────────────────────────────

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A word no model can guess: `golden` and eight lowercase letters or digits. `bytes` is the random source (a test gives its own). */
export function newNonce(bytes: (length: number) => Uint8Array = (length) => crypto.getRandomValues(new Uint8Array(length))): string {
  const random = bytes(8);
  return `golden${Array.from(random, (value) => ALPHABET[value % ALPHABET.length]).join("")}`;
}

// ── a poll that cannot hang ─────────────────────────────────────────────────────

/** What a step that did not finish says: `STALE: <step>` (the same text as `scripts/EvaluateDecisions.ts`). */
export function staleMessage(step: string, detail = ""): string {
  return `STALE: ${step}${detail === "" ? "" : `: ${detail}`}`;
}

export type PollOptions = {
  readonly timeoutMs: number;
  readonly intervalMs?: number;
  /** Test seams: the clock and the wait. */
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

/**
 * Call `check` until it returns something other than `null`, `undefined` or `false`. Past `timeoutMs` it prints `STALE: <step>` and rejects:
 * a bounded poll on a condition that can become true, never a bare sleep.
 */
export async function pollUntil<T>(step: string, check: () => Promise<T | null | undefined | false>, options: PollOptions): Promise<T> {
  const { timeoutMs, intervalMs = 500, now = Date.now, sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } = options;
  const started = now();
  for (;;) {
    const found = await check();
    if (found !== null && found !== undefined && found !== false) {
      return found;
    }
    if (now() - started >= timeoutMs) {
      const message = staleMessage(step, `no result in ${timeoutMs} ms`);
      process.stderr.write(`${message}\n`);
      throw new Error(message);
    }
    await sleep(intervalMs);
  }
}

// ── the person: approvals answered by the test ──────────────────────────────────

/** One approval the test saw and what it answered. */
export type AskRecord = { readonly sessionId: string; readonly turnId: string; readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly approved: boolean };

/** The answer policy: approve everything except the tools named. */
export function approveExcept(...denied: readonly string[]): (tool: string) => boolean {
  return (tool) => !denied.includes(tool);
}

type WaitingLike = { readonly sessionId: string; readonly turnId: string; readonly askId: string; readonly tool: string; readonly input: Readonly<Record<string, unknown>> };

/** The waiting asks of `turnId` that were not answered yet, as the answers to give (pure). */
export function planAnswers(waiting: readonly WaitingLike[], answered: ReadonlySet<string>, turnId: string, approves: (tool: string) => boolean): { ask: WaitingLike; approved: boolean }[] {
  return waiting.filter((ask) => ask.turnId === turnId && !answered.has(ask.askId)).map((ask) => ({ ask, approved: approves(ask.tool) }));
}

// ── the turn driver ─────────────────────────────────────────────────────────────

export type TurnHost = Pick<IHost, "startTurn" | "getTurn" | "listWaiting" | "answerTurn">;

const TERMINAL: readonly string[] = [SessionTurnState.FinalAnswer, SessionTurnState.Exhausted, SessionTurnState.Failed, SessionTurnState.Canceled];

/** `transcript` is the stored messages as JSON: tool results included, for a test that looks for a nonce or a result text in it. */
export type TurnRun = { readonly turnId: string; readonly state: string; readonly answer: string; readonly transcript: string; readonly asked: readonly AskRecord[] };

export type RunTurnOptions = {
  readonly host: TurnHost;
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly message: string;
  /** The step name `STALE: <step>` carries. */
  readonly step: string;
  readonly approves: (tool: string) => boolean;
  /** Every ask of every turn lands here, in order. */
  readonly record: AskRecord[];
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
};

/** The text of the assistant messages of a stored turn (a test asserts on the nonce in it, never on wording). */
export function answerOf(messages: readonly { readonly message: AiMessage }[]): string {
  return messages
    .filter((one) => one.message.role.value === "assistant")
    .map((one) => aiMessageText(one.message))
    .join("\n");
}

/**
 * Say `message` to the session, answer the asks the turn raises (the test is the person), and wait for the turn to end. A turn that does not
 * end in `timeoutMs` (a missed approval, a hung model) prints `STALE: <step>` and rejects.
 */
export async function runTurn(options: RunTurnOptions): Promise<TurnRun> {
  const { host, caller, sessionId, message, step, approves, record, timeoutMs = 240_000, intervalMs = 500 } = options;
  const started = await host.startTurn({ caller, sessionId, message });
  const turnId = started.turn?.id;
  if (turnId === undefined) {
    throw new Error(`${step}: the message was queued, not started (a turn is still running in the session)`);
  }
  const answered = new Set<string>();
  const mine: AskRecord[] = [];
  const ended = await pollUntil(
    step,
    async () => {
      const waiting = await host.listWaiting({ caller });
      for (const { ask, approved } of planAnswers(waiting.items, answered, turnId, approves)) {
        answered.add(ask.askId);
        await host.answerTurn({ caller, sessionId, turnId, askId: ask.askId, approved, reason: "golden test" });
        const seen = { sessionId, turnId, tool: ask.tool, input: ask.input, approved };
        mine.push(seen);
        record.push(seen);
      }
      const got = await host.getTurn({ caller, sessionId, turnId });
      return TERMINAL.includes(got.turn.state) ? got : null;
    },
    { timeoutMs, intervalMs },
  );
  return { turnId, state: ended.turn.state, answer: answerOf(ended.messages), transcript: JSON.stringify(ended.messages.map((one) => one.message)), asked: mine };
}

// ── tool calls in a journal ─────────────────────────────────────────────────────

/** One tool call of a turn, its start and its result paired by call id. */
export type CallRecord = {
  readonly name: string;
  readonly toolUseId: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly startedSeq: number | null;
  readonly resultSeq: number | null;
  readonly state: string | null;
};

const callOf = (line: JournalLine): Record<string, unknown> => (line.e["call"] ?? {}) as Record<string, unknown>;

/** The calls of a turn's lines: `tool.started` and `tool.result` paired by call id, in order of first sight. */
export function toolCallsOf(lines: readonly JournalLine[]): CallRecord[] {
  const byId = new Map<string, { -readonly [F in keyof CallRecord]: CallRecord[F] }>();
  for (const line of lines) {
    const kind = String(line.e["kind"]);
    if (kind !== K.ToolStarted && kind !== K.ToolResult) {
      continue;
    }
    const call = callOf(line);
    const id = String(call["toolUseId"] ?? "");
    const seq = typeof line.e["seq"] === "number" ? line.e["seq"] : null;
    const found = byId.get(id) ?? { name: String(call["name"] ?? ""), toolUseId: id, input: (call["input"] ?? {}) as Record<string, unknown>, startedSeq: null, resultSeq: null, state: null };
    if (kind === K.ToolStarted) {
      found.startedSeq = found.startedSeq ?? seq;
    } else {
      found.resultSeq = seq;
      found.state = String(call["state"] ?? "");
    }
    byId.set(id, found);
  }
  return [...byId.values()];
}

/** The calls of one tool. */
export const callsOfTool = (calls: readonly CallRecord[], name: string): CallRecord[] => calls.filter((call) => call.name === name);

/** Whether the `skills` tool loaded `skill` before the first call of `tool` started, in one turn (both by `tool.started` seq). */
export function skillLoadedBefore(calls: readonly CallRecord[], skillsTool: string, skill: string, tool: string): boolean {
  const loaded = calls.filter((call) => call.name === skillsTool && call.input["skill_name"] === skill && call.startedSeq !== null).map((call) => call.startedSeq as number);
  const used = callsOfTool(calls, tool).map((call) => call.startedSeq).filter((seq): seq is number => seq !== null);
  return loaded.length > 0 && used.length > 0 && Math.min(...loaded) < Math.min(...used);
}

// ── SKILL.md ────────────────────────────────────────────────────────────────────

/** The `key: value` lines of a leading `---` block, or null when the text has none. Values are returned as written (a quoted one keeps its quotes). */
export function frontMatterOf(text: string): Record<string, string> | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") {
    return null;
  }
  const end = lines.indexOf("---", 1);
  if (end < 0) {
    return null;
  }
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const at = line.indexOf(":");
    if (at > 0) {
      fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
  }
  return fields;
}

/** What is wrong with a SKILL.md for the skill `name` (empty: nothing): a front matter with `name` and a non-empty `description`, and a body after it. */
export function skillFileProblems(text: string, name: string): string[] {
  const fields = frontMatterOf(text);
  if (fields === null) {
    return ["no front matter"];
  }
  const problems: string[] = [];
  if (fields["name"] !== name) {
    problems.push(`name is "${fields["name"] ?? ""}", not "${name}"`);
  }
  if ((fields["description"] ?? "").replace(/^"|"$/g, "").trim() === "") {
    problems.push("description is empty");
  }
  const body = text.replace(/\r\n/g, "\n").split("\n---\n").slice(1).join("\n---\n");
  if (body.trim() === "") {
    problems.push("body is empty");
  }
  return problems;
}

/** The registry name of an MCP server's tool: `<server>___<tool>` (docs/MCP.md; `packages/plugin-mcp/src/Manager.ts`). */
export const mcpRegistryName = (server: string, tool: string): string => `${server}___${tool}`;
