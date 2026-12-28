
import { AiToolClosedSchema, stepMessage } from "@agent-harness/agent/records/Messages";
import { newId } from "@agent-harness/core";
import { AiMessageSchema, AiRole, aiMessageToolResults, aiMessageToolUses } from "@agent-harness/core/Authoring";
import { AiToolResultSchema } from "@agent-harness/core/Messages";
import { AiToolCallState, aiToolCallMoved, aiToolCallStateTerminal } from "@agent-harness/agent/tools/Call";
import { AiToolErrorKind } from "@agent-harness/agent/tools/Contract";
import { type SessionTurn, sessionMessageOf, sessionToolCallApply } from "../records";
import type { SessionEnv } from "./Support";

export const ABANDONED = "abandoned";
const REASON = "the turn's process stopped before this call finished";

async function openToolUseIds(env: SessionEnv, turn: SessionTurn): Promise<string[]> {
  const answered = new Set<string>();
  const asked: string[] = [];
  for (const stored of await env.uow.messages.ofTurns([turn.id])) {
    asked.push(...aiMessageToolUses(stored.message).map((use) => use.toolUseId));
    for (const result of aiMessageToolResults(stored.message)) {
      answered.add(result.toolUseId);
    }
  }
  return asked.filter((toolUseId) => !answered.has(toolUseId));
}

export async function closeOpenCalls(
  env: SessionEnv,
  turn: SessionTurn,
  options: { readonly code?: string; readonly reason?: string; readonly failed?: boolean } = {},
): Promise<number> {
  const code = options.code ?? ABANDONED;
  const reason = options.reason ?? REASON;
  const failed = options.failed ?? true;
  const openIds = await openToolUseIds(env, turn);
  if (openIds.length === 0) {
    return 0;
  }
  const now = env.clock.now();
  const closingId = newId();
  const error = { kind: AiToolErrorKind.Transport, code, message: reason, retryable: false };
  const rows = new Map((await env.uow.toolCalls.ofTurn(turn.id)).map((row) => [row.toolUseId, row]));
  const results = [];
  for (const toolUseId of openIds) {
    const result = AiToolResultSchema.parse({ toolUseId, output: reason, isError: true });
    results.push(result);
    const row = rows.get(toolUseId);
    if (row !== undefined && !aiToolCallStateTerminal(row.state)) {
      sessionToolCallApply(
        row,
        aiToolCallMoved(row.call, AiToolCallState.Failed, {
          error,
          result,
          resultMessageId: closingId,
          resolvedAt: now,
        }),
      );
      await env.uow.toolCalls.save(row);
    }
  }
  const sequence = await env.uow.messages.count(turn.id);
  const closing = AiMessageSchema.parse({ id: closingId, role: AiRole.TOOL, content: results });
  await env.uow.messages.append(sessionMessageOf(turn.id, sequence, closing));
  const records = stepMessage(
    openIds.map((toolUseId) => AiToolClosedSchema.parse({ toolUseId, reason, failed })),
    { id: newId() },
  );
  await env.uow.messages.append(sessionMessageOf(turn.id, sequence + 1, records));
  return openIds.length;
}
