import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationSkipReason } from "@agent-harness/core/operations/Run";
import type { AiAnswer } from "@agent-harness/core/ask/index";
import { AiStopReason, AiTurnSchema, AiUsageSchema } from "@agent-harness/core/generation/index";
import { AiRole } from "@agent-harness/core/Messages";
import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { GENERATE } from "@agent-harness/agent/default/nodes/Generate";
import { RUN_TOOLS } from "@agent-harness/agent/default/nodes/RunTools";
import { hasToolCalls } from "@agent-harness/agent/engine/Conditions";
import { AiGraph } from "@agent-harness/agent/engine/Graph";
import { END } from "@agent-harness/agent/engine/Route";
import { to } from "@agent-harness/agent/engine/Transition";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { aiToolSetTools } from "@agent-harness/agent/tools/Toolset";
import { AiToolAccess, AiToolErrorKind, aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import type { AiToolError } from "@agent-harness/agent/tools/Contract";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { AiToolFailure, LocalRuntime } from "@agent-harness/agent/tools/Local";
import type { AiGraphStep } from "@agent-harness/agent/engine/Step";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AT, SETTINGS, ScriptedGenerator, answer, eventsOf, recordingStep, toolCall, user } from "./EngineSupport";

const runtime = (): FakeRuntime => new FakeRuntime(() => aiToolCompleted("saved"));
const caller = { id: "ana", name: null, kind: "user" as const };

function yes(askId: string, duration: AiAnswer["duration"] = null): AiAnswer {
  return { askId, by: "ana", at: AT, outcome: "answered", approved: true, reason: "", duration, replies: [] };
}

describe("the permissions decide first", () => {
  test("a deny rule refuses the call, the model is told, and the loop goes on", async () => {
    const ran = runtime();

    const { result, events } = await runDefault(
      ran,
      new ScriptedGenerator(toolCall("save"), answer("I could not save.")),
      { permissions: AiPermissionSettingsSchema.parse({ deny: ["save"] }), caller },
      true,
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(ran.invoked).toEqual([]);
    expect(eventsOf(events, "tool.approval_denied").map((event) => event.decidedBy)).toEqual(["rule:save"]);
    const tool = result.context.turn.messages.find((m) => m.role === AiRole.TOOL);
    expect(tool?.content[0]).toMatchObject({ toolUseId: "tu-1", isError: true });
  });

  test("an allow rule lets the call run unasked, recorded automatic", async () => {
    const ran = runtime();
    const approver = async (): Promise<boolean> => {
      throw new Error("nobody should be asked");
    };

    const { result, events } = await runDefault(
      ran,
      new ScriptedGenerator(toolCall("save"), answer("Saved.")),
      { permissions: AiPermissionSettingsSchema.parse({ allow: ["sav*"] }), approver, caller },
      true,
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(ran.invoked).toEqual(["save"]);
    const accepted = eventsOf(events, "tool.approval_accepted");
    expect(accepted.map((event) => [event.decidedBy, event.automatic])).toEqual([["rule:sav*", true]]);
    expect(eventsOf(events, "tool.approval_requested")).toEqual([]);
  });

  test("an access level the run approves up to runs without asking a person", async () => {
    const ran = runtime();

    const { result, events } = await runDefault(
      ran,
      new ScriptedGenerator(toolCall("save"), answer("Saved.")),
      { autoApprove: "write", caller },
      true,
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "tool.approval_accepted").map((event) => event.decidedBy)).toEqual(["policy:auto_approve"]);
  });

  test("a yes for the session covers the tool's later calls, recorded as automatic", async () => {
    const ran = runtime();
    const asked: string[] = [];
    const approver = async (ask: { id: string }): Promise<AiAnswer> => {
      asked.push(ask.id);
      return yes(ask.id, "session");
    };

    const { result, events } = await runDefault(
      ran,
      new ScriptedGenerator(toolCall("save", { id: "tu-1" }), toolCall("save", { id: "tu-2" }), answer("Saved twice.")),
      { approver: approver as never, caller },
      true,
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(asked).toHaveLength(1);
    expect(ran.invoked).toEqual(["save", "save"]);
    const accepted = eventsOf(events, "tool.approval_accepted").map((event) => [event.decidedBy, event.automatic]);
    expect(accepted).toEqual([
      ["ana", false],
      ["ana", true],
    ]);
  });

  test("a yes for one call is not a yes for the next", async () => {
    const asked: string[] = [];
    const approver = async (ask: { id: string }): Promise<AiAnswer> => {
      asked.push(ask.id);
      return yes(ask.id);
    };

    await runDefault(
      runtime(),
      new ScriptedGenerator(toolCall("save", { id: "tu-1" }), toolCall("save", { id: "tu-2" }), answer("Saved twice.")),
      { approver: approver as never, caller },
      true,
    );

    expect(asked).toHaveLength(2);
  });
});

describe("the permission check is a side call under the turn's allowance", () => {
  test("with the allowance spent the check is not made: the run is skipped as budget_spent and a person is asked", async () => {
    const ran = runtime();
    const generator = new ScriptedGenerator(toolCall("save"), answer("Not saved."));
    const spent = { messages: [user("m-1", "Go.")], settings: SETTINGS, turnId: "t1", startedAt: AT, spend: { operations: { inputTokens: 50, outputTokens: 0 } } };
    const context = AiAgentContextSchema.parse({ messages: [user("m-1", "Go.")], settings: SETTINGS, budget: { maxOperationTokens: 10 }, turn: spent });

    const { events } = await runDefault(
      ran,
      generator,
      { permissions: AiPermissionSettingsSchema.parse({ mode: "auto" }), approver: async () => true, caller },
      true,
      { context: { ...context, tools: [] } as never },
    );

    expect(eventsOf(events, "tool.approval_accepted").map((event) => [event.decidedBy, event.automatic])).toEqual([["ana", false]]);
    expect(eventsOf(events, "tool.approval_denied")).toEqual([]);
    expect(eventsOf(events, "operation.skipped").map((event) => [event.run.operation, event.run.skipReason])).toEqual([[OPERATIONS["permission.check"].id, OperationSkipReason.BudgetSpent]]);
    expect(generator.calls).toBe(2);
  });
});

describe("the permission check's allowance counts what the batch has spent", () => {
  test("a check that uses the allowance up leaves the next call of the batch unchecked, and a person is asked", async () => {
    const ran = runtime();
    const two = AiTurnSchema.parse({
      message: {
        id: null,
        role: AiRole.ASSISTANT,
        content: [
          { kind: "tool_use", toolUseId: "tu-1", name: "save", input: {} },
          { kind: "tool_use", toolUseId: "tu-2", name: "save", input: {} },
        ],
      },
      stopReason: AiStopReason.ToolUse,
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const costly = answer(JSON.stringify({ answer: "no", reason: "unsure" }), { usage: AiUsageSchema.parse({ inputTokens: 12, outputTokens: 0 }) });
    const generator = new ScriptedGenerator(two, costly, answer("Done."));
    const context = AiAgentContextSchema.parse({
      messages: [user("m-1", "Go.")],
      settings: SETTINGS,
      budget: { maxOperationTokens: 10 },
      turn: { messages: [user("m-1", "Go.")], settings: SETTINGS, turnId: "t1", startedAt: AT },
    });

    const { events } = await runDefault(
      ran,
      generator,
      { permissions: AiPermissionSettingsSchema.parse({ mode: "auto" }), approver: async () => true, caller },
      true,
      { context: { ...context, tools: [] } as never },
    );

    expect(generator.calls).toBe(3);
    expect(eventsOf(events, "operation.completed").map((event) => event.run.operation)).toEqual([OPERATIONS["permission.check"].id]);
    expect(eventsOf(events, "operation.skipped").map((event) => [event.run.operation, event.run.skipReason])).toEqual([[OPERATIONS["permission.check"].id, OperationSkipReason.BudgetSpent]]);
    expect(eventsOf(events, "tool.approval_accepted").map((event) => [event.decidedBy, event.automatic])).toEqual([["ana", false], ["ana", false]]);
    expect(eventsOf(events, "tool.approval_denied")).toEqual([]);
  });
});

describe("a person's no, or no answer", () => {
  test("with `tell_model` the model reads the denial and the loop goes on", async () => {
    const ran = runtime();

    const { result, events } = await runDefault(
      ran,
      new ScriptedGenerator(toolCall("save"), answer("Understood, I will not save.")),
      { approver: async () => false, caller, onDeny: "tell_model" },
      true,
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(ran.invoked).toEqual([]);
    expect(eventsOf(events, "tool.approval_denied")).toHaveLength(1);
    const tool = result.context.turn.messages.find((m) => m.role === AiRole.TOOL);
    expect(tool?.content[0]).toMatchObject({ isError: true });
  });

  test.each([
    ["the default (end_turn)", {}, AiTurnOutcome.Canceled, 1],
    ["tell_model", { onDeny: "tell_model" as const }, AiTurnOutcome.Completed, 2],
  ])("a person's no with %s: the status and the number of model requests", async (_name, extra, status, requests) => {
    const generator = new ScriptedGenerator(toolCall("save"), answer("Understood."));

    const { result } = await runDefault(runtime(), generator, { approver: async () => false, caller, ...extra }, true);

    expect([result.status, generator.calls]).toEqual([status, requests]);
  });

  test.each([
    ["the default (end_turn)", {}],
    ["tell_model", { onDeny: "tell_model" as const }],
  ])("nobody answering in time with %s rejects the call, tells the model to proceed differently, and the loop goes on", async (_name, extra) => {
    const ran = runtime();
    const never = (): Promise<AiAnswer> => new Promise<AiAnswer>(() => undefined);
    const generator = new ScriptedGenerator(toolCall("save"), answer("I will proceed in a different way."));

    const { result, events } = await runDefault(
      ran,
      generator,
      { approver: never, caller, approvalTimeout: 0.01, ...extra },
      true,
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(generator.calls).toBe(2);
    expect(ran.invoked).toEqual([]);
    const denied = eventsOf(events, "tool.approval_denied");
    expect(denied).toHaveLength(1);
    expect(denied[0]?.decidedBy).toBe("timeout");
    expect(denied[0]?.reason).toContain("nobody answered in 0.01 s");
    expect(denied[0]?.reason).toContain("proceed in a different way");
    const tool = result.context.turn.messages.find((m) => m.role === AiRole.TOOL)?.content[0] as { output: string; isError: boolean };
    expect(tool.isError).toBe(true);
    expect(tool.output).toContain("approval_timeout");
    expect(tool.output).toContain("proceed in a different way");
  });

  test("a question not answered within askTimeout completes with a recommendation prompt, and the loop goes on", async () => {
    const never = (): Promise<AiAnswer> => new Promise<AiAnswer>(() => undefined);
    const questionInput = {
      title: "Architecture",
      questions: [
        { id: "db", title: "Which database?", options: [{ id: "sqlite", title: "SQLite" }, { id: "pg", title: "PostgreSQL" }] },
        { id: "dir", title: "Which folder?", kind: "path", params: { kind: "folder" } },
      ],
    };
    const generator = new ScriptedGenerator(
      toolCall("ask_user_question", { input: questionInput }),
      answer("Using SQLite as recommended, without guessing a folder."),
    );

    const { result, events } = await runDefault(
      runtime(),
      generator,
      { approver: never, caller, askTimeout: 0.01 },
      true,
      { clientTools: [(await import("@agent-harness/agent/tools/Ask")).askUserQuestionSpec()] },
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(generator.calls).toBe(2);
    expect(eventsOf(events, "ask.expired")).toHaveLength(1);
    const tool = result.context.turn.messages.find((m) => m.role === AiRole.TOOL)?.content[0] as { output: string; isError: boolean };
    expect(tool.isError).toBe(false);
    const parsed = JSON.parse(tool.output) as {
      answered_by: string;
      outcome: string;
      timed_out: boolean;
      note: string;
      answers: readonly Record<string, unknown>[];
    };
    expect(parsed.answered_by).toBe("timeout");
    expect(parsed.outcome).toBe("expired");
    expect(parsed.timed_out).toBe(true);
    expect(parsed.note).toContain("recommendation");
    expect(parsed.note).toContain("do not guess a path");
    expect(parsed.answers[1]?.["note"]).toContain("do not guess a path");
  });

  test("a resumed turn with AiExpired resolutions rejects timed-out approvals and lets timed-out questions proceed", async () => {
    const ran = runtime();
    const askSpec = (await import("@agent-harness/agent/tools/Ask")).askUserQuestionSpec();
    const { AiExpiredSchema } = await import("@agent-harness/agent/records/Suspension");

    const approvalGen = new ScriptedGenerator(toolCall("save", { id: "tu-a" }), answer("Proceeding without saving."));
    const { result: resumedApproval } = await runDefault(
      ran,
      approvalGen,
      {
        suspend: true,
        waitSeconds: 60,
        resolutions: new Map([["approve:tu-a", AiExpiredSchema.parse({ askId: "approve:tu-a" })]]),
        caller,
      },
      true,
    );
    expect(resumedApproval.status).toBe(AiTurnOutcome.Completed);
    expect(approvalGen.calls).toBe(2);
    expect(ran.invoked).toEqual([]);

    const questionGen = new ScriptedGenerator(
      toolCall("ask_user_question", {
        id: "tu-q",
        input: { title: "Pick", questions: [{ id: "q1", title: "Mode?", options: [{ id: "fast", title: "Fast" }] }] },
      }),
      answer("Proceeding with Fast."),
    );
    const { result: resumedQuestion } = await runDefault(
      ran,
      questionGen,
      {
        suspend: true,
        waitSeconds: 60,
        resolutions: new Map([["ask:tu-q", AiExpiredSchema.parse({ askId: "ask:tu-q" })]]),
        caller,
      },
      true,
      { clientTools: [askSpec] },
    );
    expect(resumedQuestion.status).toBe(AiTurnOutcome.Completed);
    expect(questionGen.calls).toBe(2);
    const tool = resumedQuestion.context.turn.messages.find((m) => m.role === AiRole.TOOL)?.content[0] as { output: string; isError: boolean };
    expect(tool.isError).toBe(false);
    expect(JSON.parse(tool.output)).toMatchObject({ outcome: "expired", timed_out: true, seconds: 60 });
  });

  test("an approver that throws is a denial by approver, and ends the turn failed", async () => {
    const broken = async (): Promise<AiAnswer> => {
      throw new Error("the pager is down");
    };

    const { result } = await runDefault(runtime(), new ScriptedGenerator(toolCall("save"), answer("never")), { approver: broken, caller }, true);

    expect(result.status).toBe(AiTurnOutcome.Failed);
    expect(result.error?.code).toBe("approver_failed");
  });

  test("a call that needs approval and was never approved is not sent, whatever graph led here", async () => {
    const ran = runtime();
    const { step } = await runDefault(ran, new ScriptedGenerator(answer("ok")), {}, true);
    const graph = new AiGraph("custom.nogate", {
      entry: GENERATE,
      closer: CLOSE,
      nodes: [
        GENERATE.transitions(to(RUN_TOOLS, { when: hasToolCalls(), label: "tools" }), to(END.completed)),
        RUN_TOOLS.transitions(to(GENERATE)),
      ],
    });
    const recording = recordingStep(new ScriptedGenerator(toolCall("save"), answer("Done.")), { extra: { tools: ran } });
    recording.step.toolset = step.toolset;
    const context = AiAgentContextSchema.parse({
      messages: [user("m-1")],
      tools: aiToolSetTools(step.toolset),
      settings: SETTINGS,
      turn: { messages: [user("m-1")], settings: SETTINGS, turnId: "t1", startedAt: AT },
    });

    const result = await graph.run(context, { step: recording.step });

    expect(ran.invoked).toEqual([]);
    const results = eventsOf(recording.events, "tool.result");
    expect(results.map((event) => event.call.error?.code)).toEqual(["not_approved"]);
    expect(result.status).toBe(AiTurnOutcome.Completed);
  });
});

describe("every failure kind reaches the model as text", () => {
  const root = mkdtempSync(join(tmpdir(), "ah-failure-"));
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  const probe = (run: () => Promise<string>): LocalRuntime => {
    const local = new LocalRuntime();
    local.tool({ name: "probe", description: "a probe", input: z.object({ n: z.number() }), access: AiToolAccess.Read, run });
    return local;
  };
  const files = (): LocalRuntime => builtinTools(root, { tools: [BuiltinTool.FileRead] });
  const throws = (kind: AiToolErrorKind, code: string) => (): LocalRuntime =>
    probe(async () => {
      throw new AiToolFailure(kind, code, `the ${kind} message`);
    });
  const fine = (): LocalRuntime => probe(async () => "ok");
  const broken = (): LocalRuntime =>
    probe(async () => {
      throw new Error("the disk is gone");
    });

  type Row = { name: string; kind: AiToolErrorKind; make: () => LocalRuntime; tool: string; input: Record<string, unknown>; options?: Partial<AiGraphStep>; repair?: boolean };
  const rows: Row[] = [
    { name: "input refused by the schema", kind: AiToolErrorKind.Input, make: fine, tool: "probe", input: {}, repair: true },
    { name: "non-retryable input refusal", kind: AiToolErrorKind.Input, make: throws(AiToolErrorKind.Input, "review_refused"), tool: "probe", input: { n: 1 } },
    { name: "a tool that throws", kind: AiToolErrorKind.Target, make: broken, tool: "probe", input: { n: 1 } },
    { name: "a path outside the root", kind: AiToolErrorKind.Denied, make: files, tool: "file_read", input: { op: "read", path: "../elsewhere.txt" } },
    { name: "a secret path", kind: AiToolErrorKind.Input, make: files, tool: "file_read", input: { op: "read", path: ".env" } },
    { name: "it could not be reached", kind: AiToolErrorKind.Transport, make: throws(AiToolErrorKind.Transport, "unreachable"), tool: "probe", input: { n: 1 } },
    { name: "it did not answer in time", kind: AiToolErrorKind.Timeout, make: throws(AiToolErrorKind.Timeout, "timeout"), tool: "probe", input: { n: 1 } },
    { name: "a deny rule", kind: AiToolErrorKind.Denied, make: fine, tool: "probe", input: { n: 1 }, options: { permissions: AiPermissionSettingsSchema.parse({ deny: ["probe"] }), caller } },
  ];

  test("the table covers every kind", () => {
    expect(new Set(rows.map((row) => row.kind))).toEqual(new Set(Object.values(AiToolErrorKind)));
  });

  test.each(rows)("$name: text with the code and the message, another request, the loop goes on", async (row) => {
    const generator = new ScriptedGenerator(toolCall(row.tool, { input: row.input }), answer("Understood."));
    const ran = await runDefault(row.make(), generator, row.options ?? {}, false, { grant: [row.tool] });

    expect(ran.result.status).toBe(AiTurnOutcome.Completed);
    expect(generator.calls).toBe(2);
    expect(eventsOf(ran.events, AiAgentEventKind.ToolRepairRequested)).toHaveLength(row.repair ? 1 : 0);
    expect(ran.result.context.turn.messages.filter((m) => m.role === AiRole.USER)).toHaveLength(row.repair ? 2 : 1);
    const block = ran.result.context.turn.messages.find((m) => m.role === AiRole.TOOL)?.content[0];
    expect(block).toMatchObject({ isError: true });
    const text = (block as { output: string }).output;
    expect(text).toMatch(new RegExp(`^${row.kind} error \\(\\w+\\): .+`));
    expect(JSON.stringify(generator.requests[1])).toContain(JSON.stringify(text.slice(text.indexOf(": ") + 2)).slice(1, -1));
  });

  test("a tool the agent never enabled is denied, as text, and the loop goes on", async () => {
    const generator = new ScriptedGenerator(toolCall(BuiltinTool.FileWrite), answer("Understood."));
    const ran = await runDefault(builtinTools(root, { tools: [BuiltinTool.FileRead] }), generator, {}, false, { grant: [BuiltinTool.FileRead] });

    expect(ran.result.status).toBe(AiTurnOutcome.Completed);
    expect(generator.calls).toBe(2);
    const text = ((ran.result.context.turn.messages.find((m) => m.role === AiRole.TOOL)?.content[0]) as { output: string }).output;
    expect(text).toContain(`${AiToolErrorKind.Denied} error (`);
  });
});
