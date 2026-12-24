
import { ASK_USER_QUESTION, AiSuspensionSchema } from "@agent-harness/agent";
import type { AiCaller } from "@agent-harness/core";
import { visibilityNothing } from "../Access";
import { SessionRefused } from "../Errors";
import { SessionRequestState, SessionTurnState } from "../records";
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

/** The id of the ask a turn that holds a call waits on: `ask:<call>` for the question tool, `approve:<call>` for the approval of any other tool. */
export function heldAskId(toolName: string, toolUseId: string): string {
  return `${toolName === ASK_USER_QUESTION ? "ask" : "approve"}:${toolUseId}`;
}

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

async function answered(env: SessionEnv, turn: SessionTurn, askId: string): Promise<boolean> {
  const seen = await env.uow.requests.byKey(turn.sessionId, `answer:${turn.id}:${askId}`);
  return seen !== null && (seen.state === SessionRequestState.Queued || seen.state === SessionRequestState.Applied);
}

async function itemsOf(env: SessionEnv, turn: SessionTurn): Promise<readonly WaitingItem[]> {
  const base = { sessionId: turn.sessionId, turnId: turn.id, turnState: turn.state };
  if (turn.state === SessionTurnState.AwaitingApproval) {
    const calls: Awaited<ReturnType<typeof env.uow.toolCalls.ofTurn>>[number][] = [];
    for (const row of await env.uow.toolCalls.ofTurn(turn.id)) {
      // An ask that already has its answer queued (or applied) is no longer waiting on a person, though the turn has not yet taken the answer up. `byKey` is an indexed read with no row lock, safe in a read-only unit.
      if (row.state === AWAITING_REPLY && !(await answered(env, turn, heldAskId(row.call.name, row.toolUseId)))) {
        calls.push(row);
      }
    }
    return calls.map((row) => {
      if (row.call.name === ASK_USER_QUESTION) {
        // A held question is a question, not an approval of the tool: its ask id is `ask:<call>`, and an approval sent for it matches no ask.
        const input = row.call.input as { readonly title?: unknown; readonly description?: unknown };
        return {
          ...base,
          kind: "question" as const,
          askId: heldAskId(row.call.name, row.toolUseId),
          tool: "question",
          input: row.call.input,
          title: typeof input.title === "string" && input.title !== "" ? input.title : "Question",
          description: typeof input.description === "string" ? input.description : "",
          deadline: row.deadline,
        };
      }
      return {
        ...base,
        kind: "approval" as const,
        askId: heldAskId(row.call.name, row.toolUseId),
        tool: row.call.name,
        input: row.call.input,
        title: `Approve ${row.call.name}`,
        description: "",
        deadline: row.deadline,
      };
    });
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
