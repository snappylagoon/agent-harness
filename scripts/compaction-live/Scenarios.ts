/**
 * The scenarios drive public session services only. Assertions about compaction records are not here: see Integration.ts.
 */
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import { runSessionOperation } from "@agent-harness/sessions/services/SessionOperationRuns";
import { answerAgain } from "@agent-harness/sessions/services/SessionRegeneration";

import { COMPACT_OPERATION, Operation, delegateCompactions, recordChecks, recordsOf } from "./Integration";
import type { Expect } from "./Integration";
import type { Meter } from "./Meter";
import { caller, newFact, outcomeOf, runTurn } from "./World";
import type { TurnOutcome, World } from "./World";

export type Run = {
  readonly world: World;
  readonly meter: Meter;
  readonly log: (line: string) => void;
  /** What the agent does: it holds whatever builds the compaction. */
  readonly check: (name: string, ok: boolean, detail?: string) => void;
  /** Needs the new compaction: PENDING while its settings are not accepted. */
  readonly recordCheck: (name: string, ok: boolean, detail?: string) => void;
  readonly within: <T>(step: string, work: PromiseLike<T>, onStale?: () => void) => Promise<T>;
};

export type Scenario = { readonly name: string; readonly delegates?: boolean; readonly run: (run: Run) => Promise<void> };

type Session = { sessionId: string; timelineId: string };

const TEN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

async function say(run: Run, session: Session, message: string): Promise<TurnOutcome> {
  let cancel = (): void => undefined;
  const out = await run.within(`turn "${message.slice(0, 50)}"`, runTurn(run.world.env, session.sessionId, message, (stop) => (cancel = stop)), () => cancel());
  run.log(`turn ${out.state}: ${out.answer.slice(0, 160).replaceAll("\n", " ")}`);
  return out;
}

const ended = (run: Run, out: TurnOutcome): void => run.check("the turn ends with a final answer", out.state === SessionTurnState.FinalAnswer, out.state);

const read = (ids: readonly number[], tag: string): string => `Read records ${ids.join(", ")} one at a time with read_record, then reply DONE. [task:${tag}]`;
const ask = (project: string, tag: string): string => `What is the access code for project ${project}? Do not call any tool. [task:${tag}]`;

function seed(run: Run, ids: readonly number[], tokens: number, facts: Readonly<Record<number, string>>): Map<string, string> {
  const codes = new Map<string, string>();
  for (const id of ids) {
    const project = facts[id];
    if (project === undefined) {
      run.world.records.set(id, { tokens });
    } else {
      const fact = newFact(project, tokens);
      run.world.records.set(id, fact);
      codes.set(project, fact.code);
    }
  }
  return codes;
}

async function remembers(run: Run, session: Session, codes: ReadonlyMap<string, string>, tag: string): Promise<void> {
  for (const [project, code] of codes) {
    const out = await say(run, session, ask(project, `${tag}-ask-${project}`));
    run.check(`the agent still knows the code of ${project}`, out.answer.includes(code), `wanted ${code}, answered ${out.answer.slice(0, 80)}`);
  }
}

async function records(run: Run, session: Session, expect: Partial<Expect>): Promise<void> {
  const found = await recordsOf(run.world.env, session.sessionId, session.timelineId);
  run.log(`records: ${found.turns} turns (${found.longTurnIds.length} long), ${found.compactions} compactions, ${found.blocks} blocks, ${found.turnSummaries.length} turn summaries`);
  const made = recordChecks(found, {
    compacts: true,
    summarized: [...run.meter.summarized.values()],
    compactionCalls: run.meter.count(Operation.Compaction),
    ...expect,
  });
  for (const one of made) {
    run.recordCheck(one.name, one.ok, one.detail);
  }
}

/** Enough turns to pass either trigger: two codes early, then filler. */
async function history(run: Run, session: Session, tag: string, turns = 6, tokens = 1200): Promise<Map<string, string>> {
  const ids = Array.from({ length: turns * 2 }, (_, at) => at + 1);
  const codes = seed(run, ids, tokens, { 1: "ORCHID", 3: "BASALT" });
  for (let at = 0; at < turns; at += 1) {
    ended(run, await say(run, session, read([ids[at * 2]!, ids[at * 2 + 1]!], `${tag}-${at + 1}`)));
  }
  return codes;
}

async function turnsOf(run: Run, session: Session) {
  const turns = await run.world.env.uow.turns.onTimeline(session.timelineId);
  await run.world.env.uow.commit();
  return turns;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    name: "tool_loop",
    run: async (run) => {
      const session = await run.world.newSession();
      const codes = seed(run, TEN, 1500, { 2: "ORCHID" });
      ended(run, await say(run, session, read(TEN, "loop")));
      run.check("every record was read", TEN.every((id) => run.world.toolCalls.some((one) => one.id === id)), `${run.world.toolCalls.length} tool calls`);
      await remembers(run, session, codes, "loop");
      await records(run, session, {});
    },
  },
  {
    name: "many_turns",
    run: async (run) => {
      const session = await run.world.newSession();
      const codes = await history(run, session, "many", 8);
      await remembers(run, session, codes, "many");
      await records(run, session, {});
    },
  },
  {
    name: "large_result",
    run: async (run) => {
      const session = await run.world.newSession();
      const codes = seed(run, [1], 24_000, { 1: "JUNIPER" });
      ended(run, await say(run, session, read([1], "large")));
      await remembers(run, session, codes, "large");
      await records(run, session, { compacts: false });
    },
  },
  {
    name: "delegate",
    delegates: true,
    run: async (run) => {
      const session = await run.world.newSession();
      const codes = seed(run, TEN, 1500, { 2: "ORCHID" });
      ended(run, await say(run, session, `Ask the researcher to read records ${TEN.join(", ")} and report every access code with the name of its project. Then reply DONE with the codes and their projects. [task:delegate]`));
      run.check("the delegate read the records", TEN.every((id) => run.world.toolCalls.some((one) => one.agent === "researcher" && one.id === id)), `${run.world.toolCalls.length} tool calls`);
      await remembers(run, session, codes, "delegate");
      const own = await delegateCompactions(run.world.env, session.sessionId);
      run.recordCheck("the delegate compacted", own > 0, `${own} compact blocks of the delegate`);
    },
  },
  {
    name: "branch",
    run: async (run) => {
      const session = await run.world.newSession();
      const codes = await history(run, session, "branch");
      const turns = await turnsOf(run, session);
      const before = run.meter.count(Operation.TurnSummary);
      const again = answerAgain(run.world.env, { caller, sessionId: session.sessionId, turnId: turns[turns.length - 1]!.id, message: ask("ORCHID", "branch-new"), stream: false });
      const made = await run.within("branch: answer again", again, () => void again.cancel("stale"));
      await run.world.env.uow.commit();
      const out = await outcomeOf(run.world.env, made.turn.id);
      ended(run, out);
      run.check("the branch knows the code of ORCHID", out.answer.includes(codes.get("ORCHID")!), out.answer.slice(0, 80));
      const branch = { sessionId: session.sessionId, timelineId: made.timeline.id };
      await remembers(run, branch, new Map([["BASALT", codes.get("BASALT")!]]), "branch");
      const after = run.meter.count(Operation.TurnSummary) - before;
      run.recordCheck("the shared turns are not summarized again", after <= 1, `${after} turn summary calls after the branch`);
      await records(run, branch, {});
    },
  },
  {
    name: "fork",
    run: async (run) => {
      const session = await run.world.newSession();
      const codes = await history(run, session, "fork");
      const turns = await turnsOf(run, session);
      const last = await outcomeOf(run.world.env, turns[turns.length - 1]!.id);
      const before = run.meter.count(Operation.TurnSummary);
      const forked = await branchFromMessage(run.world.env, { caller, sessionId: session.sessionId, messageId: last.messageId! });
      await run.world.env.uow.commit();
      const fork = { sessionId: forked.session.id, timelineId: forked.timeline.id };
      await remembers(run, fork, codes, "fork");
      const after = run.meter.count(Operation.TurnSummary) - before;
      run.recordCheck("the copied turns are not summarized again", after <= 2, `${after} turn summary calls after the fork`);
      await records(run, fork, {});
    },
  },
  {
    name: "compact_command",
    run: async (run) => {
      const session = await run.world.newSession();
      const codes = await history(run, session, "cmd", 3);
      const before = run.meter.count(Operation.Compaction);
      try {
        const out = await run.within("/compact", runSessionOperation(run.world.env, { caller, sessionId: session.sessionId, operation: COMPACT_OPERATION }));
        await run.world.env.uow.commit();
        run.log(`/compact: ${JSON.stringify(out.result).slice(0, 200)}`);
        run.check("/compact runs", true);
      } catch (error) {
        await run.world.env.uow.rollback();
        run.check("/compact runs", false, String(error));
      }
      const made = run.meter.count(Operation.Compaction) - before;
      run.recordCheck("/compact made a compaction call", made > 0, `${before} calls before, ${made} from /compact`);
      await remembers(run, session, codes, "cmd");
      await records(run, session, {});
    },
  },
  {
    name: "failed_summary",
    run: async (run) => {
      const session = await run.world.newSession();
      let reached = 0;
      // Only turns with no code fail: a turn with no summary reaches the block by its first and last message alone,
      // so a code in its tool results would be lost by design.
      run.meter.injection = { operation: Operation.TurnSummary, kind: "fail", when: (text) => !text.includes("IMPORTANT: The access code"), onReached: () => (reached += 1) };
      // Each turn is over long_turn_tokens by the local count too, so turn summaries are asked for offline as well.
      const codes = await history(run, session, "badsum", 6, 1600);
      await remembers(run, session, codes, "badsum");
      run.recordCheck("the failure was injected into a turn summary", reached > 0, `${reached} calls`);
      await records(run, session, { injected: Operation.TurnSummary });
    },
  },
  {
    name: "failed_compaction",
    run: async (run) => {
      const session = await run.world.newSession();
      let reached = 0;
      run.meter.injection = { operation: Operation.Compaction, kind: "fail", onReached: () => (reached += 1) };
      seed(run, TEN, 1500, { 2: "ORCHID" });
      const out = await say(run, session, read(TEN, "badcompact"));
      run.check("the failure was injected into a compaction", reached > 0, `${reached} calls`);
      const clean: readonly string[] = [SessionTurnState.FinalAnswer, SessionTurnState.Failed, SessionTurnState.Exhausted];
      run.check("the turn ends (an answer or a clear error)", clean.includes(out.state), out.state);
      run.meter.injection = null;
      ended(run, await say(run, session, "Reply with the single word OK. Do not call any tool. [task:after-bad]"));
      await records(run, session, { injected: Operation.Compaction, compacts: false });
    },
  },
  {
    name: "cancel",
    run: async (run) => {
      const session = await run.world.newSession();
      const codes = seed(run, TEN, 1500, { 2: "ORCHID" });
      let cancel = (): void => undefined;
      let reached = false;
      run.meter.injection = {
        operation: Operation.Compaction,
        kind: "hang",
        ms: 4000,
        onReached: () => {
          reached = true;
          setTimeout(() => cancel(), 500);
        },
      };
      const out = await run.within("cancel during compaction", runTurn(run.world.env, session.sessionId, read(TEN, "cancel"), (stop) => (cancel = stop)), () => cancel());
      run.check("a cancel during compaction was made", reached, reached ? "" : "no compaction call was reached");
      if (reached) {
        run.check("the turn is canceled", out.state === SessionTurnState.Canceled, out.state);
      }
      run.meter.injection = null;
      ended(run, await say(run, session, read([2], "after-cancel")));
      await remembers(run, session, codes, "cancel");
      await records(run, session, { injected: Operation.Compaction, compacts: false });
    },
  },
];
