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
} from "@agent-harness/core/ask/index";
import type { AiToolCall } from "./Call";
import { AiToolAccess, AiToolErrorKind, AiToolSpecSchema, aiToolError, type AiToolError, type AiToolSpec } from "./Contract";
import { validationMessage } from "./Local";

/**
 * `ask_user_question`: the tool the model calls to put questions to the person it is working for.
 *
 * The model fills in the questions (a title and a description each, and options that have the same), and the person
 * answers them. **The person's answer is the tool's result.** It is not sent to a runtime: the loop asks the person
 * (`core/ask`) and ends the call from what they answered, so the answer reaches the model as the result of its own call,
 * in the fixed shape `answerResult` writes. Every question always takes the person's own text besides its options, so
 * the model never has to guess a complete list.
 *
 * A call whose input does not fit (no questions, an option listed twice, too many of either) is an `input` error, which
 * the loop asks the model to correct like any other tool call.
 */
export const ASK_USER_QUESTION = "ask_user_question";

/** What the model fills in: the questions. The ids, the subject and the context are the loop's. */
export const AiAskUserQuestionInputSchema = z
  .strictObject({
    title: z.string().min(1).describe("What the questions are about, in a few words."),
    description: z.string().default("").describe("Why you are asking, so the person can answer well."),
    questions: z.array(AiQuestionSchema).min(1).readonly(),
  })
  .readonly();
export type AiAskUserQuestionInput = z.infer<typeof AiAskUserQuestionInputSchema>;

/**
 * The schema with every `$ref` replaced by what it points at: a provider that does not follow references still reads
 * all of it.
 */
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

/** The JSON schema a model is shown for an input type: inlined, and without the draft marker and the title. */
export function modelSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  const { $schema: _draft, title: _title, ...rest } = inlined(json);
  return rest;
}

/** The `ask_user_question` tool, to be offered when a person can be asked. */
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

/** An `ask_user_question` call whose input does not fit; `error` is what the model reads. */
export class AiAskInputInvalid extends Error {
  readonly error: AiToolError;

  constructor(message: string) {
    super(message);
    this.name = "AiAskInputInvalid";
    this.error = aiToolError(AiToolErrorKind.Input, "invalid_input", message, false);
  }
}

/** The ask an `ask_user_question` call makes. Its id is the call's, so asking again asks the same thing. */
export function askUserQuestion(call: AiToolCall, limits?: AiAskLimits | null): AiQuestionAsk {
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

/**
 * What the model reads as the result of `ask_user_question`: who answered, and for each question what they chose and
 * wrote. The person's own words are data in a field, never text the model is told to obey. The keys are what the model
 * reads, so they keep the Python's snake_case.
 */
export function answerResult(ask: AiQuestionAsk, answer: AiAnswer): string {
  const shape: Record<string, unknown> = { answered_by: answer.by, outcome: answer.outcome };
  if (answer.outcome === AiAnswerOutcome.Declined) {
    shape.reason = answer.reason || "the person chose not to answer";
  } else {
    const replies = new Map(answer.replies.map((reply) => [reply.questionId, reply]));
    shape.answers = ask.questions.map((question) => {
      const reply = replies.get(question.id);
      if (question.kind === AiQuestionKind.Path) {
        // a place on disk: the path is the person's own text; no reply is a decline the model must respect, not a gap to fill by guessing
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
