/**
 * The live runner of the bench: one fresh in-process host on Bedrock per run (tests/golden/files/Live.ts), a new session, the seeded
 * folder, one message with the approvals approved, then the checker. Only entered without `--fake`, with `LIVE=1` (it spends tokens).
 */
import { BENCH_TASKS, seedFolder } from "../../tests/golden/bench/Tasks";
import { ARMS, dialectKind, RUN_TIMEOUT_MS } from "./Pure";
import type { RunResult, RunSpec } from "./Pure";

export async function liveRun(spec: RunSpec): Promise<RunResult> {
  const { askAndWait, newSession, openLiveHost, toolCalls } = await import("../../tests/golden/files/Live");
  const task = BENCH_TASKS.find((t) => t.id === spec.task);
  const tools = ARMS[spec.arm].tools;
  if (task === undefined) throw new Error(`bench: unknown task or arm in ${JSON.stringify(spec)}`);
  const started = Date.now();
  const live = await openLiveHost({ model: spec.model, tools });
  const result: RunResult = { ...spec, success: false, reason: "", inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, turns: 0, calls: {}, dialectErrors: 0, timedOut: false, approvalsAsked: 0, approvalsDenied: 0, wallMs: 0 };
  try {
    const { sessionId, folder } = await newSession(live);
    seedFolder(folder, task);
    try {
      await askAndWait(live, sessionId, task.prompt, RUN_TIMEOUT_MS - 10_000);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (text.startsWith("STALE")) result.timedOut = true;
      else result.reason = text;
    }
    for (const turn of (await live.host.listTurns({ caller: live.caller, sessionId })).items) {
      result.turns++;
      result.inputTokens += turn.inputTokens;
      result.cachedTokens += turn.cacheReadTokens;
      result.outputTokens += turn.outputTokens;
      result.costUsd += Number(turn.costUsd ?? 0);
    }
    for (const call of await toolCalls(live, sessionId)) {
      result.calls[call.name] = (result.calls[call.name] ?? 0) + 1;
      if (call.state === "denied") result.approvalsDenied++;
      if (call.name === "bash" && dialectKind(`${call.output}\n${call.errorCode ?? ""}`) !== null) result.dialectErrors++;
    }
    result.approvalsAsked = live.approve.asked.length;
    const check = await task.check(folder);
    result.success = check.pass && !result.timedOut;
    if (result.reason === "") result.reason = check.reason;
  } finally {
    await live.dispose();
    result.wallMs = Date.now() - started;
  }
  return result;
}
