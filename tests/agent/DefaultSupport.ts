import { DEFAULT_GRAPH } from "@agent-harness/agent/default/index";
import type { AiGraph, AiGraphResult } from "@agent-harness/agent/engine/Graph";
import type { AiGraphStep } from "@agent-harness/agent/engine/Step";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { AiToolAccess, AiToolSpecSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolInvocation, AiToolOutcome, AiToolSpec, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { aiToolSetTools, resolveTools } from "@agent-harness/agent/tools/Toolset";
import { AT, SETTINGS, recordingStep, user } from "./EngineSupport";
import type { ScriptedGenerator } from "./EngineSupport";

export function spec(name: string, access: AiToolAccess): AiToolSpec {
  return AiToolSpecSchema.parse({
    tool: { name, description: `${name} tool`, inputSchema: { type: "object", properties: {} } },
    access,
  });
}

/** A runtime that serves `lookup` (a read) and `save` (a write), answering from `answers`. */
export class FakeRuntime implements IAiToolRuntime {
  readonly invoked: string[] = [];

  constructor(private readonly answers: (call: AiToolInvocation, at: number) => AiToolOutcome) {}

  async tools(): Promise<AiToolSpec[]> {
    return [spec("lookup", AiToolAccess.Read), spec("save", AiToolAccess.Write)];
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    this.invoked.push(call.tool);
    return this.answers(call, this.invoked.length);
  }
}

export type Ran = { result: AiGraphResult; events: AiAgentEvent[]; context: AiAgentContext; step: AiGraphStep };

export type RunOptions = {
  canApprove?: boolean;
  /** Tools a person answers (`ask_user_question`): offered when listed. */
  clientTools?: readonly AiToolSpec[];
  /** The tool names the agent grants: `lookup`, `save` and the client tools by default. */
  grant?: readonly string[];
  /** A suspended turn's context, to resume it. */
  context?: AiAgentContext;
  /** The graph to run: the default one when none is given. */
  graph?: AiGraph;
  /** The node a suspended turn is entered at again. */
  start?: string;
};

/** One turn of the default graph over a runtime and a scripted model, or a resume of a suspended one. */
export async function runDefault(
  runtime: IAiToolRuntime,
  generator: ScriptedGenerator,
  extra: Partial<AiGraphStep> = {},
  canApprove = false,
  options: RunOptions = {},
): Promise<Ran> {
  const { step, events } = recordingStep(generator, { extra: { tools: runtime, ...extra } });
  const clientTools = options.clientTools ?? [];
  const grant = options.grant ?? ["lookup", "save", ...clientTools.map((tool) => tool.tool.name)];
  step.toolset = await resolveTools(runtime, aiToolListOf(grant), { canApprove: options.canApprove ?? canApprove, clientTools });
  const context =
    options.context ??
    AiAgentContextSchema.parse({
      messages: [user("m-1", "Go.")],
      tools: aiToolSetTools(step.toolset),
      settings: SETTINGS,
      turn: { messages: [user("m-1", "Go.")], settings: SETTINGS, turnId: "t1", startedAt: AT },
    });
  const result = await (options.graph ?? DEFAULT_GRAPH).run(context, { step, start: options.start ?? null });
  return { result, events, context, step };
}
