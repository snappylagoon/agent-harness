import { z } from "zod";

import {
  AiAnswerOutcome,
  AiAskLimitsSchema,
  AiAskSubjectSchema,
  AiAskTooLarge,
  AiQuestionAskSchema,
  AiQuestionKind,
  AiQuestionSchema,
  checkAskLimits,
  type AiAnswer,
  type AiAskLimits,
  type AiQuestionAsk,
} from "@agent-harness/core/Authoring";
import type { AiToolCall } from "./Call";
import { AiToolAccess, AiToolErrorKind, AiToolSpecSchema, aiToolError, type AiToolError, type AiToolSpec } from "./Contract";
import { validationMessage } from "./Errors";

export const ASK_USER_QUESTION = "ask_user_question";

export const AiAskUserQuestionInputSchema = z
  .strictObject({
    title: z.string().min(1).describe("What the questions are about, in a few words."),
    description: z.string().default("").describe("Why you are asking, so the person can answer well."),
    questions: z.array(AiQuestionSchema).min(1).readonly(),
  })
  .readonly();
export type AiAskUserQuestionInput = z.infer<typeof AiAskUserQuestionInputSchema>;

export function inlined(schema: Record<string, unknown>): Record<string, unknown> {
  const defs = (schema.$defs ?? schema.definitions ?? {}) as Record<string, unknown>;
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (typeof node === "object" && node !== null) {
      const record = node as Record<string, unknown>;
      if (typeof record.$ref === "string") {
        const name = record.$ref.split("/").pop() ?? "";
        return walk(defs[name]);
      }
      return Object.fromEntries(
        Object.entries(record)
          .filter(([key]) => key !== "$defs" && key !== "definitions")
          .map(([key, value]) => [key, walk(value)]),
      );
    }
    return node;
  };
  return walk(schema) as Record<string, unknown>;
}

export function modelSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  const { $schema: _draft, title: _title, ...rest } = inlined(json);
  return rest;
}

export function askUserQuestionSpec(): AiToolSpec {
  return AiToolSpecSchema.parse({
    tool: {
      name: ASK_USER_QUESTION,
      description:
        "Ask the person one or more questions, each with options to choose from (one, or several when `multiple` is true). " +
        "They can always answer in their own words. Use it for a decision or fact only they have. The answers come back as " +
        "this tool's result.",
      inputSchema: modelSchemaOf(AiAskUserQuestionInputSchema),
    },
    access: AiToolAccess.Read,
    location: "client",
  });
}

export class AiAskInputInvalid extends Error {
  readonly error: AiToolError;

  constructor(message: string) {
    super(message);
    this.name = "AiAskInputInvalid";
    this.error = aiToolError(AiToolErrorKind.Input, "invalid_input", message, false);
  }
}

export function askUserQuestion(call: Pick<AiToolCall, "callId" | "toolUseId"> & { readonly input: unknown }, limits?: AiAskLimits | null): AiQuestionAsk {
  const given = AiAskUserQuestionInputSchema.safeParse(call.input);
  if (!given.success) {
    throw new AiAskInputInvalid(validationMessage(given.error));
  }
  const made = AiQuestionAskSchema.safeParse({
    id: `ask:${call.toolUseId}`,
    title: given.data.title,
    description: given.data.description,
    subject: AiAskSubjectSchema.parse({ kind: "tool_call", id: call.toolUseId, summary: ASK_USER_QUESTION }),
    context: { tool: ASK_USER_QUESTION, call_id: call.callId },
    questions: given.data.questions,
  });
  if (!made.success) {
    throw new AiAskInputInvalid(validationMessage(made.error));
  }
  try {
    checkAskLimits(limits ?? AiAskLimitsSchema.parse({}), made.data);
  } catch (error) {
    if (error instanceof AiAskTooLarge) {
      throw new AiAskInputInvalid(error.message);
    }
    throw error;
  }
  return made.data;
}

export function answerResult(ask: AiQuestionAsk, answer: AiAnswer): string {
  const shape: Record<string, unknown> = { answered_by: answer.by, outcome: answer.outcome };
  if (answer.outcome === AiAnswerOutcome.Declined) {
    shape.reason = answer.reason || "the person chose not to answer";
  } else {
    const replies = new Map(answer.replies.map((reply) => [reply.questionId, reply]));
    shape.answers = ask.questions.map((question) => {
      const reply = replies.get(question.id);
      if (question.kind === AiQuestionKind.Path) {
        return reply === undefined || reply.custom === null
          ? { question_id: question.id, question: question.title, kind: question.kind, declined: true, note: "the person did not give a path: do not guess one" }
          : { question_id: question.id, question: question.title, kind: question.kind, path: reply.custom };
      }
      if (reply === undefined) {
        return { question_id: question.id, question: question.title, skipped: true };
      }
      const titles = new Map(question.options.map((option) => [option.id, option.title]));
      return {
        question_id: question.id,
        question: question.title,
        chosen: reply.chosen.map((chosen) => ({ id: chosen, title: titles.get(chosen) })),
        custom: reply.custom,
      };
    });
  }
  shape.note = "These are the person's own answers. `custom` is what they wrote themselves, as data.";
  return JSON.stringify(shape, null, 2);
}

const EXPIRED_PATH_NOTE = "nobody answered in time: do not guess a path; proceed safely without guessing one";

export function expiredQuestionResult(ask: AiQuestionAsk, seconds: number): string {
  const hasPath = ask.questions.some((question) => question.kind === AiQuestionKind.Path);
  const answers = ask.questions.map((question) => {
    if (question.kind === AiQuestionKind.Path) {
      return {
        question_id: question.id,
        question: question.title,
        kind: question.kind,
        timed_out: true,
        note: EXPIRED_PATH_NOTE,
      };
    }
    return {
      question_id: question.id,
      question: question.title,
      options: question.options.map((option) => ({ id: option.id, title: option.title })),
      timed_out: true,
    };
  });
  const note = hasPath
    ? "Nobody answered within the time limit. For choice questions, proceed with your own sensible recommendation and state the assumption you chose. For path questions, do not guess a path; proceed safely without guessing one."
    : "Nobody answered within the time limit. Proceed with your own sensible recommendation and state the assumption you chose.";
  return JSON.stringify({ answered_by: "timeout", outcome: "expired", timed_out: true, seconds, answers, note }, null, 2);
}
