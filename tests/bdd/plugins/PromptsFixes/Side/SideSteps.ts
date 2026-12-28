import { expect } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import type { IPromptSource } from "@agent-harness/agent/prompts/Source";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import type { Session } from "@agent-harness/sessions/records/Session";
import { newJournalPolicy } from "@agent-harness/sessions/Journal";
import type { SessionJournal } from "@agent-harness/sessions/Journal";
import { runAfterTurn } from "@agent-harness/sessions/services/SessionSideCalls";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationEventKind, operationEventKindOf } from "@agent-harness/core/operations/Run";
import type { OperationRun } from "@agent-harness/core/operations/Run";

import { FakeRuntime, runDefault } from "../../../../agent/DefaultSupport";
import { ScriptedGenerator, agentContext, answer, chatSystemText, chatTexts, toolCall, user } from "../../../../agent/EngineSupport";
import { StepRegistry } from "../../../Gherkin";

function textOf(request: ChatRequest): string {
  return [chatSystemText(request), ...chatTexts(request)].join("\n");
}

export class SideWorld {
  readonly source = new Map<string, string>();

  operations: Record<string, unknown> = {};

  requests: string[] = [];

  recorded: AiMessage[] = [];

  runs: OperationRun[] = [];

  get prompts(): IPromptSource | null {
    return this.source.size === 0 ? null : { get: (id: string) => this.source.get(id) ?? null };
  }

  get lastRequest(): string {
    const found = this.requests.at(-1);
    if (found === undefined) {
      throw new Error("the model was not called");
    }
    return found;
  }

  contextOfTurn(): AiAgentContext {
    const messages = [user("u1", "Please rename the module."), aiMessageFromText(AiRole.ASSISTANT, "Renamed it.", { id: "a1" })];
    const base = agentContext(messages, { turnLength: 2 });
    const settings = { ...base.settings, operations: this.operations };
    return AiAgentContextSchema.parse({ ...base, settings, turn: { ...base.turn, settings } });
  }
}

export const steps = new StepRegistry<SideWorld>();


steps.step("the prompt source has {string} as {string}", (world: SideWorld, id: string, text: string) => {
  world.source.set(id, text);
});


steps.step("the last request to the model contains {string}", (world: SideWorld, text: string) => {
  expect(world.lastRequest).toContain(text);
});

steps.step("the last request to the model does not contain {string}", (world: SideWorld, text: string) => {
  expect(world.lastRequest).not.toContain(text);
});

steps.step("the session type sets the {string} prompt to {string}", (world: SideWorld, operation: string, text: string) => {
  const [aspect, name] = operation.split(".") as [string, string];
  world.operations = { ...world.operations, [aspect]: { operations: { [name]: { prompt: text } } } };
});

steps.step("the journal kept a run of {string} that ended {string}", (world: SideWorld, operation: string, status: string) => {
  const found = world.runs.filter((run) => run.operation === operation);
  expect(found.map((run) => run.status)).toEqual([status as OperationRun["status"]]);
  expect(operationEventKindOf(found[0]!.status)).toBe(OperationEventKind.Completed);
});

const OPERATION_OF = { title: ["title", "generate"], memory: ["memory", "extract"] } as const;

async function afterTurn(world: SideWorld, flag: "title" | "memory", reply: string): Promise<void> {
  const [aspect, name] = OPERATION_OF[flag];
  const held = (world.operations[aspect] ?? {}) as { operations?: Record<string, object> };
  world.operations = { ...world.operations, [aspect]: { ...held, enabled: true, operations: { ...held.operations, [name]: { ...held.operations?.[name], enabled: true } } } };
  const generator = new ScriptedGenerator(answer(reply));
  const agent = new AiAgent("agent", { model: "test:m", client: generator });
  const journal = {
    record: async (message: AiMessage) => void world.recorded.push(message),
    recordRun: async (run: OperationRun) => void world.runs.push(run),
  } as unknown as SessionJournal;
  const env = {
    client: null,
    screen: null,
    prompts: world.prompts,
    uow: { sessions: { get: async () => null }, operationRuns: { recent: async () => [] }, summaries: { turnSummariesFor: async () => [] } },
    clock: { now: () => new Date(0) },
  } as unknown as SessionEnv;
  const session = { id: "ses_1", tenant: "t", title: null } as unknown as Session;
  await runAfterTurn(env, agent, world.contextOfTurn(), session, newJournalPolicy({ [flag]: true, timelineId: "tl_1" }), journal, "turn_1");
  world.requests = generator.requests.map((request) => textOf(request));
}

steps.step("the title is made after a turn that ran no graph, the model answering {string}", (world: SideWorld, reply: string) => afterTurn(world, "title", reply));

steps.step("the facts are made after a turn that ran no graph, the model answering {string}", (world: SideWorld, reply: string) => afterTurn(world, "memory", reply));

steps.step("the permission check judges a write in auto mode, the model answering {string}", async (world: SideWorld, reply: string) => {
  const generator = new ScriptedGenerator(toolCall("save"), answer(reply), answer("Saved."));
  const runtime = new FakeRuntime(() => aiToolCompleted("saved"));
  const caller = { id: "ana", name: null, kind: "user" as const };
  await runDefault(
    runtime,
    generator,
    { permissions: AiPermissionSettingsSchema.parse({ mode: "auto" }), caller, ...(world.prompts === null ? {} : { prompts: world.prompts }) },
    true,
  );
  world.requests = generator.requests.map((request) => textOf(request));
});

steps.step("the request to the model number {int} contains {string}", (world: SideWorld, number: number, text: string) => {
  expect(world.requests[number - 1] ?? "").toContain(text);
});

steps.step("the request to the model number {int} does not contain {string}", (world: SideWorld, number: number, text: string) => {
  expect(world.requests[number - 1] ?? "").not.toContain(text);
});
