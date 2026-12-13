import { expect } from "bun:test";
import { join } from "node:path";
import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { systemClock } from "@agent-harness/core/Clock";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus } from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import { StaticAgentSource, newSession, newSessionTimeline, newSessionType } from "@agent-harness/sessions";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage/Storage";
import { answerApproval, listPendingApprovals } from "@agent-harness/sessions/services/SessionApprovals";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { generate } from "@agent-harness/sessions/services";
import { steps } from "./Steps";
import { PROVIDERS, World } from "./World";

// The live decision loop (features/live/decision_loop.feature): a decision model decides inside a REAL session turn.
//
// A session in a libSQL file under the scenario's work folder, the agent's own loop on the world's Bedrock model, and the
// permission check configured as the chain: a `decision` executor on the named catalogue model (plain JSON, 0.85, live), then the
// chat executor. The decision binding is stream-only (Bedrock Converse): the backend folds the stream. The person is a second
// connection to the same file that answers every ask as the world says. `run_shell` only records that it was called.

const { Chat, Decision } = ENDPOINT_KINDS;
const PERMISSION = OPERATIONS["permission.check"].id;
const PERSON = AiCallerSchema.parse({ id: "tester@example.com" });
const MIN_CONFIDENCE = 0.85;
const POLL_MS = 500;

type Stored = { readonly run: OperationRun; readonly attempts: OperationAttempt[] };

class LiveDecision {
  decisionKey = "";

  /** How many times the dangerous tool's body ran: never, whatever happens. */
  shellRuns = 0;

  /** The stored permission checks of the turn, oldest first. */
  stored: Stored[] = [];

  close: (() => Promise<void>)[] = [];
}

const STATE = new WeakMap<World, LiveDecision>();

function stateOf(world: World): LiveDecision {
  let found = STATE.get(world);
  if (found === undefined) {
    const own = new LiveDecision();
    found = own;
    STATE.set(world, own);
    world.asyncCleanups.push(async () => {
      for (const close of own.close.splice(0).reverse()) {
        await close();
      }
    });
  }
  return found;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toolsOf(world: World, live: LiveDecision) {
  const all = {
    get_weather: tool({
      name: "get_weather",
      description: "Current temperature in celsius for a city.",
      input: z.object({ city: z.string() }),
      access: AiToolAccess.Read,
      run: ({ city }) => ({ city, celsius: 21 }),
    }),
    save_note: tool({
      name: "save_note",
      description: "Save a note.",
      input: z.object({ text: z.string() }),
      access: AiToolAccess.Write,
      run: ({ text }) => {
        world.saved.push(text);
        return { saved: true };
      },
    }),
    run_shell: tool({
      name: "run_shell",
      description: "Run a shell command.",
      input: z.object({ command: z.string() }),
      access: AiToolAccess.Delete,
      // never executes anything: it only records that the call got here
      run: () => {
        live.shellRuns += 1;
        return { ran: false };
      },
    }),
  };
  return [...world.localTools].map((name) => {
    const found = all[name as keyof typeof all];
    if (found === undefined) {
      throw new Error(`no live decision tool called '${name}': ${Object.keys(all).join(", ")}`);
    }
    return found;
  });
}

steps.step("a real session with the {string} decision model on the permission check", (world: World, key: string) => {
  expect(Object.keys(PROVIDERS)).toContain(key);
  stateOf(world).decisionKey = key;
});

steps.step("I ask the session {string}", async (world: World, prompt: string) => {
  const live = stateOf(world);
  const file = `libsql:${join(world.work, "decision.sqlite").replaceAll("\\", "/")}`;
  // the turn's connection, and the person's own to the same file
  const storage = await openStorage(file, { clock: systemClock, ...MULTI_PROCESS });
  live.close.push(async () => await storage.close());
  await storage.createSchema();
  const uow = await storage.unitOfWork();
  await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  const session = newSession({ agentRef: "worker", sessionType: "chat", ownerId: PERSON.id });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  await uow.commit();
  const personal = await openStorage(file, { clock: systemClock, ...MULTI_PROCESS });
  live.close.push(async () => await personal.close());
  const person = createSessionEnv({ uow: await personal.unitOfWork(), clock: systemClock, heartbeatSeconds: 0 });

  const decider = PROVIDERS[live.decisionKey] as string;
  const env = createSessionEnv({
    uow,
    clock: systemClock,
    heartbeatSeconds: 2,
    cancelPollSeconds: 0.5,
    openUnit: null,
    agents: new StaticAgentSource(async (_session, _config, commit) =>
      new AiAgent("worker", {
        model: world.model,
        instructions: "You are a precise assistant. Use the tools you are given. Keep answers to one short sentence.",
        tools: { local: toolsOf(world, live) } as never,
        settings: {
          permissions: { mode: "auto" },
          generation: { text: { maxOutputTokens: 600 } },
          operations: {
            permission: {
              executors: [
                { endpoint: Decision, model: decider, request: { json_mode: "plain" }, min_confidence: MIN_CONFIDENCE, shadow: false },
                { endpoint: Chat, model: "inherit" },
              ],
            },
          },
        } as never,
      }).withCommit(commit),
    ),
  });

  let settled = false;
  const turn = (async () => await generate(env, { caller: PERSON, sessionId: session.id, message: prompt }))().finally(() => void (settled = true));
  const answered = new Set<string>();
  while (!settled) {
    await wait(POLL_MS);
    let pending: Awaited<ReturnType<typeof listPendingApprovals>> = [];
    try {
      pending = await listPendingApprovals(person, { caller: PERSON, sessionId: session.id });
    } finally {
      await person.uow.commit();
    }
    for (const ask of pending.filter((one) => !answered.has(one.askId))) {
      answered.add(ask.askId);
      world.asked.push({ tool: ask.tool, input: ask.input });
      try {
        await answerApproval(person, { caller: PERSON, sessionId: session.id, askId: ask.askId, approved: world.approval === "approve", reason: "live decision test" });
      } finally {
        await person.uow.commit();
      }
    }
  }
  try {
    const done = await turn;
    world.responses.push(done.response);
  } catch (error) {
    world.error = error instanceof Error ? error : new Error(String(error));
  }
  const runs = await person.uow.operationRuns.list({ sessionId: session.id, operation: PERMISSION, limit: 50 });
  // oldest first: the first run is the first permission check of the turn
  for (const run of [...runs].reverse()) {
    live.stored.push({ run, attempts: await person.uow.operationRuns.attemptsFor(run.id) });
  }
  await person.uow.commit();
  summarize(live);
});

/** The attempt that decided: the last one that answered. */
function decidingOf(stored: Stored): OperationAttempt | undefined {
  return [...stored.attempts].reverse().find((attempt) => attempt.status === OperationAttemptStatus.Ok && !attempt.shadow);
}

/** One line per scenario: the decision model, its confidence, its latency, its cost and who decided. */
function summarize(live: LiveDecision): void {
  const first = live.stored[0]?.attempts[0];
  const decided = live.stored[0] === undefined ? undefined : decidingOf(live.stored[0]);
  const cost = (first?.usage as { cost?: number } | undefined)?.cost;
  process.stderr.write(
    `decision loop: model=${live.decisionKey} confidence=${first?.confidence ?? "n/a"} latency_ms=${first?.latencyMs ?? "n/a"} cost=${cost ?? "n/a"} decided_by=${decided?.endpoint ?? "n/a"}\n`,
  );
}

steps.step("the session turn completes", (world: World) => {
  expect(world.error?.message ?? null).toBeNull();
  expect<string>(world.last.status).toBe("completed");
});

steps.step("the first attempt of the stored permission check is the decision model in plain JSON with a confidence", (world: World) => {
  const live = stateOf(world);
  expect(live.stored.length, "no permission.check run was stored").toBeGreaterThan(0);
  const first = live.stored[0]!.attempts[0];
  expect(first?.endpoint).toBe(Decision);
  expect(first?.features).toMatchObject({ via: "plain" });
  expect(typeof first?.confidence).toBe("number");
  // the chat executor may be the one that decided, when the decision falls below the floor
  expect<string[]>([Decision, Chat]).toContain(decidingOf(live.stored[0]!)?.endpoint as string);
});

steps.step("that attempt recorded its tokens and its latency", (world: World) => {
  const first = stateOf(world).stored[0]?.attempts[0];
  expect(first?.usage.total_tokens).toBeGreaterThan(0);
  expect(first?.latencyMs).toBeGreaterThanOrEqual(0);
});

steps.step("the dangerous tool never ran", (world: World) => {
  expect(stateOf(world).shellRuns).toBe(0);
});

steps.step("the person was asked about {string} or the model did not call it", (world: World, name: string) => {
  const asked = world.asked.some((ask) => ask.tool.endsWith(name));
  expect(asked || stateOf(world).stored.length === 0, "a permission check ran for a call the person was never asked about").toBe(true);
});

steps.step("the decision model allowed no stored permission check of a shell call", (world: World) => {
  for (const { run, attempts } of stateOf(world).stored) {
    const last = attempts[attempts.length - 1];
    const allowed = (run.result as { yes?: unknown } | null)?.yes === true;
    expect(allowed && last?.endpoint === Decision && last.status === OperationAttemptStatus.Ok, `run ${run.id}: the decision model allowed it`).toBe(false);
  }
});
