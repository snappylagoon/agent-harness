import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import type { AiCaller } from "@agent-harness/core/Caller";
import type { IHost } from "@agent-harness/host";
import { SessionTurnState } from "@agent-harness/sessions/records/index";

import type { JournalLine } from "../support/JournalVerifier";


const K = AiAgentEventKind;


const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function newNonce(bytes: (length: number) => Uint8Array = (length) => crypto.getRandomValues(new Uint8Array(length))): string {
  const random = bytes(8);
  return `golden${Array.from(random, (value) => ALPHABET[value % ALPHABET.length]).join("")}`;
}


export function staleMessage(step: string, detail = ""): string {
  return `STALE: ${step}${detail === "" ? "" : `: ${detail}`}`;
}

export type PollOptions = {
  readonly timeoutMs: number;
  readonly intervalMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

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


export type AskRecord = { readonly sessionId: string; readonly turnId: string; readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly approved: boolean };

export function approveExcept(...denied: readonly string[]): (tool: string) => boolean {
  return (tool) => !denied.includes(tool);
}

type WaitingLike = { readonly sessionId: string; readonly turnId: string; readonly askId: string; readonly tool: string; readonly input: Readonly<Record<string, unknown>> };

export function planAnswers(waiting: readonly WaitingLike[], answered: ReadonlySet<string>, turnId: string, approves: (tool: string) => boolean): { ask: WaitingLike; approved: boolean }[] {
  return waiting.filter((ask) => ask.turnId === turnId && !answered.has(ask.askId)).map((ask) => ({ ask, approved: approves(ask.tool) }));
}


export type TurnHost = Pick<IHost, "startTurn" | "getTurn" | "listWaiting" | "answerTurn">;

const TERMINAL: readonly string[] = [SessionTurnState.FinalAnswer, SessionTurnState.Exhausted, SessionTurnState.Failed, SessionTurnState.Canceled];

export type TurnRun = { readonly turnId: string; readonly state: string; readonly answer: string; readonly transcript: string; readonly asked: readonly AskRecord[] };

export type RunTurnOptions = {
  readonly host: TurnHost;
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly message: string;
  readonly step: string;
  readonly approves: (tool: string) => boolean;
  readonly record: AskRecord[];
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
};

export function answerOf(messages: readonly { readonly message: AiMessage }[]): string {
  return messages
    .filter((one) => one.message.role.value === "assistant")
    .map((one) => aiMessageText(one.message))
    .join("\n");
}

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


export type CallRecord = {
  readonly name: string;
  readonly toolUseId: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly startedSeq: number | null;
  readonly resultSeq: number | null;
  readonly state: string | null;
};

const callOf = (line: JournalLine): Record<string, unknown> => (line.e["call"] ?? {}) as Record<string, unknown>;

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

export const callsOfTool = (calls: readonly CallRecord[], name: string): CallRecord[] => calls.filter((call) => call.name === name);

export function skillLoadedBefore(calls: readonly CallRecord[], skillsTool: string, skill: string, tool: string): boolean {
  const loaded = calls.filter((call) => call.name === skillsTool && call.input["skill_name"] === skill && call.startedSeq !== null).map((call) => call.startedSeq as number);
  const used = callsOfTool(calls, tool).map((call) => call.startedSeq).filter((seq): seq is number => seq !== null);
  return loaded.length > 0 && used.length > 0 && Math.min(...loaded) < Math.min(...used);
}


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

export const mcpRegistryName = (server: string, tool: string): string => `${server}___${tool}`;
