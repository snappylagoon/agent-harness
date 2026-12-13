import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload, isoOrNull } from "../Payload";
import { OPTIONAL_TOOL_CALL_SHAPE, optionalToolCallFields } from "../Projections";

/**
 * A tool, or the loop, asks the person questions (`ask.requested`). MCP elicitation is a later emitter. A gate that answers
 * automatically is a later widening of the capability (`docs/specs/HOOKS_PLAN.md`), so the event is `observe` here.
 */
export const ElicitationPayloadSchema = hookPayload(HookEvent.Elicitation, {
  ask_id: z.string().min(1),
  title: z.string(),
  description: z.string(),
  subject: z.strictObject({ kind: z.string(), id: z.string(), summary: z.string() }),
  questions: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      description: z.string(),
      multiple: z.boolean(),
      required: z.boolean(),
      options: z.array(z.strictObject({ id: z.string(), title: z.string(), description: z.string() })),
    }),
  ),
  ...OPTIONAL_TOOL_CALL_SHAPE,
  deadline: z.iso.datetime().nullable(),
});
export type ElicitationPayload = z.infer<typeof ElicitationPayloadSchema>;

export const Elicitation = {
  name: HookEvent.Elicitation,
  group: HookGroup.UserInteraction,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.AskRequested], place: "MCP elicitation: a new emitter in the MCP client" },
  matcherField: "tool_name",
  modifies: { input: null, output: null },
  schema: ElicitationPayloadSchema,
  fromLoop: (event) => {
    if (event.kind !== AiAgentEventKind.AskRequested) {
      return null;
    }
    const { ask } = event;
    return {
      ask_id: ask.id,
      title: ask.title,
      description: ask.description,
      subject: { kind: ask.subject.kind, id: ask.subject.id, summary: ask.subject.summary },
      questions: ask.questions.map((question) => ({
        id: question.id,
        title: question.title,
        description: question.description,
        multiple: question.multiple,
        required: question.required,
        options: question.options.map((option) => ({ id: option.id, title: option.title, description: option.description })),
      })),
      ...optionalToolCallFields(event.call),
      deadline: isoOrNull(event.deadline),
    };
  },
} as const satisfies HookEventDescriptor;
