import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const SessionQuestionPayloadSchema = hookPayload(HookEvent.SessionQuestion, {
  ask_id: z.string().min(1),
  session_type: z.string(),
  question_count: z.number().int().nonnegative(),
});

export const SessionQuestion = {
  name: HookEvent.SessionQuestion,
  group: HookGroup.Session,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "sessions: the turn journal commits an ask for a person" },
  matcherField: "session_type",
  modifies: { input: null, output: null },
  schema: SessionQuestionPayloadSchema,
} as const satisfies HookEventDescriptor;
