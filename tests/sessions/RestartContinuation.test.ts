import { describe, expect, test } from "bun:test";

import { TurnTrigger } from "@agent-harness/core";
import { SessionState, SessionTurnState, TRUSTED_METADATA, newSessionTurn } from "@agent-harness/sessions/records/index";
import type { Session, SessionTurn } from "@agent-harness/sessions/records/index";
import { CONTINUE_MAX_AGE_SECONDS, MAX_CONTINUATION_CHAIN, RESTART_CONTINUE_PROMPT, ContinuationBlock, continuationBlock, continuationChainOf } from "@agent-harness/sessions/services/RestartContinuation";
import { recoverStaleTurns } from "@agent-harness/sessions/services/SessionRecovery";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { turnRequestStored, newTurnRequest } from "@agent-harness/sessions/services/TurnRequest";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ManualClock } from "@agent-harness/core/Clock";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { sourceOf } from "./ServicesCSupport";
import { fresh, seedSession, seedTurn, START } from "../db/support";
import { claudeSessionExists, sessionFileUnder, withoutMissingResume } from "../../packages/plugin-harnesses/src/NativeSession";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NOW = new Date(START.getTime() + 60_000);
const turnOf = (init: Partial<SessionTurn>): SessionTurn => newSessionTurn({ sessionId: "s", originTimelineId: "t", depth: 0, state: SessionTurnState.Running, ...init });
const sessionOf = (init: Partial<Session> = {}) => ({ state: SessionState.Active, parentSessionId: null, ...init }) as Session;

describe("continuationBlock", () => {
  test.each([
    ["running", turnOf({}), sessionOf(), 0, null],
    ["waiting for approval", turnOf({ state: SessionTurnState.AwaitingApproval }), sessionOf(), 0, ContinuationBlock.NotRunning],
    ["stopped", turnOf({ cancelRequestedAt: NOW }), sessionOf(), 0, ContinuationBlock.Stopped],
    ["closed session", turnOf({}), sessionOf({ state: SessionState.Closed }), 0, ContinuationBlock.SessionClosed],
    ["no session", turnOf({}), null, 0, ContinuationBlock.SessionClosed],
    ["sub-agent", turnOf({}), sessionOf({ parentSessionId: "p" }), 0, ContinuationBlock.ChildSession],
    ["chain of 3", turnOf({}), sessionOf(), MAX_CONTINUATION_CHAIN, ContinuationBlock.ChainLimit],
  ] as const)("%s", (_name, turn, session, chain, expected) => {
    expect(continuationBlock(turn, session, chain)).toBe(expected);
  });
});

describe("continuationChainOf", () => {
  const link = (id: string, continues: string | null, startedAt: Date) =>
    turnOf({ id, trigger: TurnTrigger.RestartContinuation, continuesTurnId: continues, startedAt });
  test("counts continuations inside the window and stops at an older one", () => {
    const a = link("a", null, new Date(NOW.getTime() - 20 * 60_000));
    const b = link("b", "a", new Date(NOW.getTime() - 60_000));
    const c = link("c", "b", new Date(NOW.getTime() - 30_000));
    const all = new Map([a, b].map((turn) => [turn.id, turn]));
    expect(continuationChainOf(c, all, NOW)).toBe(2);
    expect(continuationChainOf(turnOf({ trigger: null }), all, NOW)).toBe(0);
  });
});

describe("restart sweep", () => {
  async function world(init: Partial<SessionTurn>) {
    const { uow, clock } = fresh();
    const { session, timeline } = await seedSession(uow, { ownerId: "ann" });
    const caller = AiCallerSchema.parse({ id: "ann" });
    const turn = await seedTurn(uow, session, timeline, 0, {
      claimedBy: "old-worker", startedAt: START, lastEventAt: START, harness: "claude_code", runtimeSessionId: "11111111-1111-4111-8111-111111111111",
      request: turnRequestStored(newTurnRequest({ caller, message: "do it" })), ...init,
    });
    await uow.commit();
    const pending: string[] = [];
    const env = createSessionEnv({ uow, clock: new ManualClock(NOW), agents: sourceOf(new ScriptedGenerator(answer("ok"))), onTurnPending: (id) => pending.push(id) });
    return { env, uow, turn, pending };
  }
  const sweep = (env: Awaited<ReturnType<typeof world>>["env"], continueCutShort = true) =>
    recoverStaleTurns(env, { idleForSeconds: 0, workerGone: (id) => id === "old-worker", continueCutShort });

  test("a running turn is failed and continued with the native session and the cut-short prompt", async () => {
    const { env, uow, turn, pending } = await world({});
    const out = await sweep(env);
    expect((await uow.turns.get(turn.id))?.state).toBe(SessionTurnState.Failed);
    const next = out.continued[turn.id];
    expect(next).toBeDefined();
    expect(pending).toEqual([next as string]);
    const made = (await uow.turns.get(next as string)) as SessionTurn;
    expect(made.continuesTurnId).toBe(turn.id);
    expect(made.trigger).toBe(TurnTrigger.RestartContinuation);
    const metadata = made.request["metadata"] as Record<string, string>;
    expect(metadata[TRUSTED_METADATA.ResumeSessionId]).toBe(turn.runtimeSessionId as string);
    expect(metadata[TRUSTED_METADATA.ResumeHarness]).toBe("claude_code");
    expect(JSON.stringify(made.request["message"])).toContain(RESTART_CONTINUE_PROMPT.slice(0, 40));
  });

  test.each([
    ["a stopped turn", { cancelRequestedAt: START }],
    ["a turn waiting for approval", { state: SessionTurnState.AwaitingApproval }],
  ] as const)("%s is not continued", async (_name, init) => {
    const { env } = await world(init as Partial<SessionTurn>);
    expect((await sweep(env)).continued).toEqual({});
  });

  test.each([
    ["a worker the caller cannot prove dead", { continueWorkerGone: () => false }, {}],
    ["a turn quiet for more than the age bound", {}, { lastEventAt: new Date(NOW.getTime() - (CONTINUE_MAX_AGE_SECONDS + 60) * 1000) }],
  ] as const)("%s is closed but not continued", async (_name, extra, init) => {
    const { env, uow, turn } = await world(init as Partial<SessionTurn>);
    const out = await recoverStaleTurns(env, { idleForSeconds: 0, workerGone: (id) => id === "old-worker", continueCutShort: true, ...extra });
    expect(out.recovered).toEqual([turn.id]);
    expect(out.continued).toEqual({});
  });

  test("a second engine sweeping the same turn does not continue it twice", async () => {
    const { env, turn } = await world({});
    const first = await sweep(env);
    const second = await sweep(env);
    expect(Object.keys(first.continued)).toEqual([turn.id]);
    expect(second.continued).toEqual({});
  });

  test("a sweep that is not a restart does not continue", async () => {
    const { env } = await world({});
    expect((await sweep(env, false)).continued).toEqual({});
  });

  test("a turn already three continuations deep is not continued again", async () => {
    const { uow, clock } = fresh();
    const { session, timeline } = await seedSession(uow, { ownerId: "ann" });
    const caller = AiCallerSchema.parse({ id: "ann" });
    let previous: string | null = null;
    let last!: SessionTurn;
    for (let depth = 0; depth <= MAX_CONTINUATION_CHAIN; depth += 1) {
      last = await seedTurn(uow, session, timeline, depth, {
        state: depth === MAX_CONTINUATION_CHAIN ? SessionTurnState.Running : SessionTurnState.Failed,
        trigger: depth === 0 ? null : TurnTrigger.RestartContinuation, continuesTurnId: previous,
        claimedBy: "old-worker", startedAt: new Date(NOW.getTime() - 30_000), lastEventAt: START,
        request: turnRequestStored(newTurnRequest({ caller, message: "do it" })),
      });
      previous = last.id;
    }
    await uow.commit();
    const env = createSessionEnv({ uow, clock: new ManualClock(NOW), agents: sourceOf(new ScriptedGenerator(answer("ok"))) });
    const out = await recoverStaleTurns(env, { idleForSeconds: 0, workerGone: (id) => id === "old-worker", continueCutShort: true });
    expect(out.recovered).toContain(last.id);
    expect(out.continued).toEqual({});
    void clock;
  });
});

describe("native session lookup", () => {
  test("finds a session file and drops a missing resume", () => {
    const root = mkdtempSync(join(tmpdir(), "native-"));
    mkdirSync(join(root, "projects", "p"), { recursive: true });
    writeFileSync(join(root, "projects", "p", "abc.jsonl"), "");
    expect(claudeSessionExists("abc", { CLAUDE_CONFIG_DIR: root })).toBe(true);
    expect(sessionFileUnder(root, "zzz")).toBe(false);
    const exists = (id: string) => id === "abc";
    expect(withoutMissingResume({ resume: "abc", x: 1 }, exists)).toEqual({ resume: "abc", x: 1 });
    expect(withoutMissingResume({ resume: "nope", resumeCwd: "/a", x: 1 }, exists)).toEqual({ x: 1 });
  });
});
