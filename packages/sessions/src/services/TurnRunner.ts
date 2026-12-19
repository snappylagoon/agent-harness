/**
 * A turn, from its start to its end: what `generate`, `regenerate`, `edit`, `startTurn` and `executeTurn` share.
 *
 * A turn is started and then executed, and the two can be apart:
 *
 *     start    ① ensure   ② check the history   ③ write the turn: `pending` (waits for a worker) or `running` (claimed at once)
 *     execute  ④ claim    ⑤ prepare the first context   ⑥ build the agent   ⑦ run the loop   ⑧ close the turn
 *
 * `runTurn` is both in one call, for `generate`, `regenerate` and `edit`, which hold the request open for the whole turn;
 * `startTurn` and `executeTurn` (`SessionTurns.ts`) are the two halves, for a run that is created now and executed by a
 * background task or a worker in another unit of work, possibly another process.
 *
 * - **ensure:** the session can take a turn: it is open, nothing is running or waiting, an agent source is there and its
 *   `limits` are not reached (`limitReached`). Nothing is written before it passes.
 * - **check the history:** a history that cannot be trusted refuses when the turn is started (`hydrate`), before a turn
 *   exists.
 * - **The turn exists before the loop starts.** Its row, and its place on the timeline, are committed first, as `pending`
 *   or `running`: either guards the session (`turnInFlight`), because a row lock would be released by the first commit.
 *   What it was asked (`TurnRequest`) is stored on it, so whoever executes it needs nothing but the turn.
 * - **claim:** `pending` becomes `running` in one atomic update, so two workers never run one turn.
 * - **prepare:** the first context, from the database (`Context.ts`): the turns *before* this one, fitted to the session
 *   settings, and, once the agent is built, the facts it may recall: candidates for its message (`Recall.ts`), a record on
 *   its context.
 * - **build:** the agent source builds the agent from the type's runtime (`Runtime.ts`), with the journal as its commit
 *   sink. Every message and call is committed as the loop reaches it, one transaction per event, so a process that dies
 *   mid-turn leaves rows that say exactly how far it got; and what the kind projects (a title, a summary, facts) is kept
 *   with them.
 * - **A turn is never left `running`.** If anything throws (the journal, the agent source, the caller going away), the
 *   turn is closed `failed` (or `canceled` for a cancellation) before the error goes on. A turn left `pending` is not
 *   stuck: it waits.
 *
 * The unit of work is held for the whole execution: do not use it for anything else until the run has ended.
 *
 * Deviations from the Python: money arithmetic on `limits.maxCostUsd` is floating point (a limit is a float there too);
 * a consumer that stops iterating a turn early (the Python `GeneratorExit`) ends it `canceled` in the generator's
 * `finally`, as does an `AbortError`.
 *
 * The code is in the files beside this one; this file keeps every name the turn runner exported:
 * `TurnTypes.ts` (the results and codes), `TurnRequest.ts` (what a turn was asked), `TurnStart.ts` (steps ① to ③),
 * `TurnExecute.ts` (steps ④ to ⑧, the loop), `TurnAgent.ts` (the agent's definition and the resumed run), `TurnClose.ts`
 * (closing the row once, suspending) and `TurnAbandon.ts` (a turn that did not finish). The loop does not import the
 * sub-agent runner: the callers pass it (`DelegateRunnerFactory`).
 */

export { executeClaimed, runTurn } from "./TurnExecute";
export type { DelegateRunnerFactory } from "./TurnExecute";
export { abandonedCause } from "./TurnAbandon";
export { lostConnection } from "./TurnClose";
export { newTurnRequest, turnMemoryTags, turnRequestOf, turnRequestStored } from "./TurnRequest";
export type { TurnRequest } from "./TurnRequest";
export { createTurn, ensureCanRun, loadRunSettings, turnSettings, withSessionLabels } from "./TurnStart";
export { CONNECTION_LOST, INLINE, TURN_LOST, isTurnResult } from "./TurnTypes";
export type { RunSettings, TurnResult } from "./TurnTypes";
