
import { AiSuspensionSchema } from "@agent-harness/agent";
import type { AiCaller } from "@agent-harness/core";
import { visibilityNothing } from "../Access";
import { SessionRefused } from "../Errors";
import { SessionTurnState } from "../records";
import type { SessionTurn } from "../records";
import { requireIntRange } from "./Support";
import type { SessionEnv } from "./Support";

export type ListWaitingInput = {
  readonly caller: AiCaller;
  readonly cursor?: string | null;
  readonly limit?: number;
};

export type WaitingItem = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly turnState: SessionTurnState;
  readonly kind: "approval" | "question";
  readonly askId: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly title: string;
  readonly description: string;
  readonly deadline: Date | null;
};

export type ListWaitingOutput = {
  readonly items: readonly WaitingItem[];
  readonly nextCursor: string | null;
};

const AWAITING_REPLY = "awaiting_reply";

function offsetOf(cursor: string | null | undefined): number {
  if (cursor === undefined || cursor === null) {
    return 0;
  }
  const offset = Number(cursor);
  if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(offset)) {
    throw new SessionRefused("invalid_cursor", "the cursor is not one this list gave");
  }
  return offset;
}

async function itemsOf(env: SessionEnv, turn: SessionTurn): Promise<readonly WaitingItem[]> {
  const base = { sessionId: turn.sessionId, turnId: turn.id, turnState: turn.state };
  if (turn.state === SessionTurnState.AwaitingApproval) {
    const calls = (await env.uow.toolCalls.ofTurn(turn.id)).filter((row) => row.state === AWAITING_REPLY);
    return calls.map((row) => ({
      ...base,
      kind: "approval" as const,
      askId: `approve:${row.toolUseId}`,
      tool: row.call.name,
      input: row.call.input,
      title: `Approve ${row.call.name}`,
      description: "",
      deadline: row.deadline,
    }));
  }
  return AiSuspensionSchema.parse(turn.suspension).waiting.map((waiting) => ({
    ...base,
    kind: waiting.kind,
    askId: waiting.ask.id,
    tool: waiting.kind === "question" ? "question" : waiting.call.name,
    input: waiting.call.input,
    title: waiting.ask.title,
    description: waiting.ask.description,
    deadline: waiting.deadline,
  }));
}

export async function listWaiting(env: SessionEnv, input: ListWaitingInput): Promise<ListWaitingOutput> {
  const limit = input.limit ?? 100;
  requireIntRange("limit", limit, 1, 500);
  const offset = offsetOf(input.cursor);
  const visible = env.access.visibility(input.caller);
  if (visibilityNothing(visible)) {
    return { items: [], nextCursor: null };
  }
  const turns = await env.uow.turns.waiting({ visible }, { limit: limit + 1, offset });
  const page = turns.slice(0, limit);
  const items: WaitingItem[] = [];
  for (const turn of page) {
    items.push(...(await itemsOf(env, turn)));
  }
  return { items, nextCursor: turns.length > limit ? String(offset + limit) : null };
}
