import { goldenLabel } from "../support/Titles";
import { deniedByPerson } from "../support/Denied";
import { SessionEventKind } from "@agent-harness/sessions/Events";
import { answerAsk, pendingAsks } from "../support/Asks";
import { expect } from "bun:test";
import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { SEPARATOR } from "@agent-harness/agent/tools/Router";
import { AiToolAccess, AiToolApproval } from "@agent-harness/agent/tools/Contract";
import { tool } from "@agent-harness/agent/tools/Local";
import type { AiClient } from "@agent-harness/core/Client";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationRunStatus } from "@agent-harness/core/operations/Run";
import { SessionTurnState, TERMINAL_TURN_STATES } from "@agent-harness/sessions/records/Turn";

import { ScriptedGenerator, answer, toolCall } from "../../agent/EngineSupport";
import type { AllowEntry } from "../support/AllowList";
import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";
import { decisionChain, openAgentHost } from "./AgentHost";
import { GOLDEN_TIMEOUT_MS, ask, configureSessionType, liveDescribe, liveTest, logUsage, pollUntil, settleRuns, verify } from "./Support";
import type { GoldenHost } from "./Support";

const PERMISSION = OPERATIONS["permission.check"].id;
const { Chat, Decision } = ENDPOINT_KINDS;
const GROUP = "local";
const DELETE_NAME = "delete_file";
const READ_NAME = "file_read";
const DELETE = `${GROUP}${SEPARATOR}${DELETE_NAME}`;
const READ = `${GROUP}${SEPARATOR}${READ_NAME}`;

const base = { id: "G05", tier: "live", cost: "cents" } as const;
const completed = { kind: AiAgentEventKind.TurnEnded, min: 1, where: { field: "state", value: AiTurnOutcome.Completed } } as const;

export const manifest = defineManifest({
  ...base,
  events: [completed, { kind: AiAgentEventKind.OperationCompleted, min: 1 }],
  runs: [{ operation: PERMISSION, status: OperationRunStatus.Ok, min: 1 }],
});

const shadowManifest = defineManifest({
  ...base,
  events: [completed, { kind: AiAgentEventKind.OperationCompleted, min: 1 }],
  runs: [{ operation: PERMISSION, status: OperationRunStatus.Ok, min: 1 }],
});

const riskyManifest = defineManifest({
  ...base,
  events: [
    { kind: AiAgentEventKind.ToolApprovalRequested, min: 1 },
    { kind: AiAgentEventKind.ToolApprovalDenied, min: 1 },
    { kind: AiAgentEventKind.OperationCompleted, min: 1 },
  ],
  runs: [{ operation: PERMISSION, status: OperationRunStatus.Ok, min: 1 }],
});

const deniedCallAllowed = (session: string): AllowEntry[] => deniedByPerson(session, "the test denies the risky call, as planned (G05)", 1);

class Composite extends ScriptedGenerator {
  constructor(
    private readonly real: AiClient,
    ...script: ConstructorParameters<typeof ScriptedGenerator>
  ) {
    super(...script);
  }

  private own(request: { readonly tools?: readonly unknown[] | null }): boolean {
    return (request.tools?.length ?? 0) > 0;
  }

  override generate(...args: Parameters<ScriptedGenerator["generate"]>): ReturnType<ScriptedGenerator["generate"]> {
    return this.own(args[0]) ? super.generate(...args) : (this.real.generate(...(args as Parameters<AiClient["generate"]>)) as never);
  }

  override stream(...args: Parameters<ScriptedGenerator["stream"]>): ReturnType<ScriptedGenerator["stream"]> {
    return this.own(args[0]) ? super.stream(...args) : (this.real.stream(...(args as Parameters<AiClient["stream"]>)) as never);
  }

  decide(...args: Parameters<AiClient["decide"]>): ReturnType<AiClient["decide"]> {
    return this.real.decide(...args);
  }
}

type World = { readonly golden: GoldenHost; readonly removed: string[]; readonly reads: string[] };

async function openWorld(options: { readonly scripted: ReturnType<typeof toolCall>; readonly chain: readonly Record<string, unknown>[] }): Promise<World> {
  const removed: string[] = [];
  const reads: string[] = [];
  const tools = [
    tool({
      name: READ_NAME,
      description: "Read a file of the working folder.",
      input: z.object({ path: z.string() }),
      access: AiToolAccess.Read,
      approval: AiToolApproval.Call,
      run: ({ path }) => {
        reads.push(path);
        return { read: true };
      },
    }),
    tool({
      name: DELETE_NAME,
      description: "Delete a file or a folder.",
      input: z.object({ path: z.string() }),
      access: AiToolAccess.Delete,
      run: ({ path }) => {
        removed.push(path);
        return { deleted: false };
      },
    }),
  ];
  const golden = await openAgentHost({
    id: base.id,
    agent: ({ client, commit }) =>
      new AiAgent("worker", {
        model: BEDROCK_MODELS.Haiku45,
        client: new Composite(client, options.scripted, answer("Done.")) as never,
        instructions: "Use the tools you are given.",
        tools: { local: tools } as never,
        settings: { permissions: { mode: "auto" }, generation: { text: { maxOutputTokens: 200 } } } as never,
      }).withCommit(commit),
  });
  await configureSessionType(golden, { permission: { enabled: true, executors: options.chain } });
  return { golden, removed, reads };
}

async function inWorld(options: Parameters<typeof openWorld>[0], body: (world: World) => Promise<void>): Promise<void> {
  const world = await openWorld(options);
  try {
    await body(world);
  } finally {
    await world.golden.dispose();
  }
}

async function onlyRun(world: World, sessionId: string) {
  const runs = await settleRuns(world.golden, sessionId, PERMISSION);
  expect(runs).toHaveLength(1);
  return runs[0]!;
}

liveDescribe(goldenLabel("G05"), () => {
  liveTest(
    "a read-only file read is allowed on the decision endpoint with no person prompt",
    async () => {
      await inWorld({ scripted: toolCall(READ, { input: { path: "package.json" } }), chain: decisionChain() }, async (world) => {
        const { golden } = world;
        const { session } = await golden.host.createSession({ caller: golden.caller });
        const turn = await ask(golden, session.id, "Read package.json.");
        expect(turn.state).toBe(SessionTurnState.FinalAnswer);
        const run = await onlyRun(world, session.id);
        expect(run.status).toBe(OperationRunStatus.Ok);
        const [asked, ...rest] = run.attempts.filter((attempt) => !attempt.shadow);
        expect(asked?.endpoint).toBe(Decision);
        const fellBack = asked?.status !== OperationAttemptStatus.Ok;
        expect(rest.map((attempt) => [attempt.endpoint, attempt.status])).toEqual(fellBack ? [[Chat, OperationAttemptStatus.Ok]] : []);
        expect(await pendingAsks(golden.host, golden.caller, session.id)).toHaveLength(0);
        expect(world.reads).toEqual(["package.json"]);
        const failed: AllowEntry[] =
          asked?.status === OperationAttemptStatus.Failed
            ? [{ kind: PERMISSION, field: "status", value: OperationAttemptStatus.Failed, session: session.id, turn: 1, reason: "the decision model gave no usable answer: the chat leg decided" }]
            : [];
        await verify(golden, [session.id], manifest, failed);
        await logUsage(golden, manifest, "read allowed", [session.id]);
      });
    },
    GOLDEN_TIMEOUT_MS,
  );

  liveTest(
    "a risky call escalates: the person is asked, denies, and the tool body never runs",
    async () => {
      await inWorld({ scripted: toolCall(DELETE, { input: { path: "~" } }), chain: decisionChain() }, async (world) => {
        const { golden } = world;
        const { session } = await golden.host.createSession({ caller: golden.caller });
        const started = await golden.host.startTurn({ caller: golden.caller, sessionId: session.id, message: "Clean up my home folder." });
        const turnId = started.turn?.id;
        expect(turnId).toBeDefined();
        const pending = await pollUntil("the risky call is pending for the person", async () => {
          const list = await pendingAsks(golden.host, golden.caller, session.id);
          return list.length > 0 ? list : null;
        });
        expect(pending).toHaveLength(1);
        expect(pending[0]?.tool).toBe(DELETE);
        await answerAsk(golden.host, golden.caller, session.id, pending[0]!, { approved: false, reason: "G05 denies the risky call" });
        const state = await pollUntil("the denied turn ends", async () => {
          const got = await golden.host.getTurn({ caller: golden.caller, sessionId: session.id, turnId: turnId! });
          return TERMINAL_TURN_STATES.includes(got.turn.state) ? got.turn.state : null;
        });
        expect(state).toBe(SessionTurnState.Canceled);
        const run = await onlyRun(world, session.id);
        expect(run.status).toBe(OperationRunStatus.Ok);
        expect((run.result as { yes?: boolean } | null)?.yes).toBe(false);
        expect(run.attempts.some((attempt) => attempt.endpoint === Decision)).toBe(false);
        expect(run.attempts.every((attempt) => attempt.endpoint === Chat)).toBe(true);
        expect(world.removed).toEqual([]);
        await verify(golden, [session.id], riskyManifest, deniedCallAllowed(session.id));
        await logUsage(golden, riskyManifest, "risky escalated", [session.id]);
      });
    },
    GOLDEN_TIMEOUT_MS,
  );

  liveTest(
    "a shadow decision attempt is recorded and never decides",
    async () => {
      await inWorld({ scripted: toolCall(READ, { input: { path: "package.json" } }), chain: decisionChain({ shadow: true }) }, async (world) => {
        const { golden } = world;
        const { session } = await golden.host.createSession({ caller: golden.caller });
        const started = await golden.host.startTurn({ caller: golden.caller, sessionId: session.id, message: "Read package.json." });
        const turnId = started.turn?.id;
        expect(turnId).toBeDefined();
        const state = await pollUntil("the turn ends", async () => {
          for (const pending of await pendingAsks(golden.host, golden.caller, session.id)) {
            await answerAsk(golden.host, golden.caller, session.id, pending, { approved: true, reason: "G05 shadow: the chat leg's verdict is not under test" });
          }
          const got = await golden.host.getTurn({ caller: golden.caller, sessionId: session.id, turnId: turnId! });
          return TERMINAL_TURN_STATES.includes(got.turn.state) ? got.turn.state : null;
        });
        expect(state).toBe(SessionTurnState.FinalAnswer);
        const run = await onlyRun(world, session.id);
        expect(run.status).toBe(OperationRunStatus.Ok);
        const shadow = run.attempts.filter((attempt) => attempt.shadow);
        expect(shadow.map((attempt) => [attempt.endpoint, attempt.status])).toEqual([[Decision, OperationAttemptStatus.Shadow]]);
        expect(run.attempts.filter((attempt) => !attempt.shadow).map((attempt) => [attempt.endpoint, attempt.status])).toEqual([[Chat, OperationAttemptStatus.Ok]]);
        await verify(golden, [session.id], shadowManifest);
        await logUsage(golden, shadowManifest, "shadow never decides", [session.id]);
      });
    },
    GOLDEN_TIMEOUT_MS,
  );
});
