/**
 * A long session for the load-path bench and tests: every turn is a user message, an assistant message with `calls` tool uses,
 * the tool message that answers them, a final assistant answer in markdown, and one stored tool call per use.
 */

import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { toolCall } from "../db/support";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { SessionTurnState, sessionMessageOf, sessionToolCallOf, newSessionMessageContext, type Session, type SessionTimeline } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { seedTurn } from "../db/support";

export type LongSessionShape = { readonly turns: number; readonly calls: number; readonly outputBytes: number };

const markdown = (bytes: number, turn: number): string => {
  const block = `## Result ${turn}\n\nSome **bold** text, a list:\n\n- one\n- two\n\n\`\`\`ts\nconst value = ${turn};\n\`\`\`\n\n`;
  return block.repeat(Math.max(1, Math.ceil(bytes / block.length)));
};

/** Append `shape.turns` finished turns to the timeline (not committed). Returns the turn ids in order. */
export async function seedLongSession(uow: ISessionUnitOfWork, session: Session, timeline: SessionTimeline, shape: LongSessionShape): Promise<string[]> {
  const ids: string[] = [];
  for (let depth = 0; depth < shape.turns; depth += 1) {
    const turn = await seedTurn(uow, session, timeline, depth + 1, { state: SessionTurnState.FinalAnswer });
    ids.push(turn.id);
    const uses = Array.from({ length: shape.calls }, (_, index) => ({ kind: "tool_use", toolUseId: `use-${depth}-${index}`, name: "bash", input: { command: `echo ${index}` } }));
    const messages = [
      AiMessageSchema.parse({ id: `m-${depth}-0`, role: AiRole.USER, content: [{ kind: "text", text: `Question ${depth}: please do the thing` }] }),
      AiMessageSchema.parse({ id: `m-${depth}-1`, role: AiRole.ASSISTANT, content: [{ kind: "text", text: "Looking." }, ...uses] }),
      ...(shape.calls === 0
        ? []
        : [AiMessageSchema.parse({ id: `m-${depth}-2`, role: AiRole.TOOL, content: uses.map((use) => ({ kind: "tool_result", toolUseId: use.toolUseId, output: "x".repeat(shape.outputBytes) })) })]),
      AiMessageSchema.parse({ id: `m-${depth}-3`, role: AiRole.ASSISTANT, content: [{ kind: "text", text: markdown(shape.outputBytes, depth) }] }),
    ];
    await uow.usage.recordContext(
      newSessionMessageContext({
        turnId: turn.id,
        messageId: `m-${depth}-3`,
        tenant: session.tenant,
        sessionId: session.id,
        purpose: "turn",
        step: 1,
        model: "demo:model",
        at: new Date(Date.UTC(2026, 0, 1, 12, 0, depth)),
        inputTokens: 1000 + depth * 50,
        components: Array.from({ length: 40 + depth * 4 }, (_, part) => ({ kind: part % 2 === 0 ? "user" : "assistant", name: null, tokens: 50 })) as never,
      }),
    );
    for (const [index, message] of messages.entries()) {
      await uow.messages.append(sessionMessageOf(turn.id, index, message));
    }
    for (const [index, use] of uses.entries()) {
      await uow.toolCalls.add(
        sessionToolCallOf(
          turn.id,
          toolCall(`c-${depth}-${index}`, {
            toolUseId: use.toolUseId,
            sourceMessageId: `m-${depth}-1`,
            sourceContentIndex: index + 1,
            state: AiToolCallState.Succeeded,
            result: { kind: "tool_result", toolUseId: use.toolUseId, output: "x".repeat(shape.outputBytes), isError: false },
            resultMessageId: `m-${depth}-2`,
          }),
        ),
      );
    }
  }
  return ids;
}
