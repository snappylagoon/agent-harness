import type { AiCaller } from "@agent-harness/core/Caller";
import type { IHost } from "@agent-harness/host";

export type Ask = {
  readonly askId: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly turnId: string;
  readonly raisedSessionId?: string;
};

type AskHost = Pick<IHost, "listPendingApprovals" | "listWaiting" | "answerApproval" | "answerTurn">;

export async function pendingAsks(host: AskHost, caller: AiCaller, sessionId: string): Promise<readonly Ask[]> {
  const own = (await host.listWaiting({ caller, limit: 500 })).items
    .filter((item) => item.sessionId === sessionId && item.kind === "approval")
    .map((item): Ask => ({ askId: item.askId, tool: item.tool, input: item.input, turnId: item.turnId }));
  const raised = (await host.listPendingApprovals({ caller, sessionId })).map(
    (ask): Ask => ({ askId: ask.askId, tool: ask.tool, input: ask.input, turnId: ask.raisedTurnId, raisedSessionId: ask.raisedSessionId }),
  );
  return [...own, ...raised];
}

export async function answerAsk(
  host: AskHost,
  caller: AiCaller,
  sessionId: string,
  ask: Ask,
  answer: { readonly approved: boolean; readonly reason: string; readonly duration?: "once" },
): Promise<void> {
  if (ask.raisedSessionId === undefined) {
    await host.answerTurn({ caller, sessionId, turnId: ask.turnId, askId: ask.askId, ...answer });
    return;
  }
  await host.answerApproval({ caller, sessionId, askId: ask.askId, raisedSessionId: ask.raisedSessionId, ...answer });
}
