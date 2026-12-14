import { z } from "zod";

import { repr } from "../Base";
import {
  AiApprovalDurationSchema,
  AiAskLimitsSchema,
  AiQuestionKind,
  aiApprovalDuration,
  durationWidth,
  type AiApprovalAsk,
  type AiAskLimits,
  type AiQuestionAsk,
} from "./Asks";

/**
 * What a person answers, and the check that stands between an answer and anything that uses it.
 *
 * An answer steers a run, so it is never taken on trust. `checkAnswer(ask, answer)` verifies it against the ask it
 * answers: every chosen id exists, a single-choice question has one reply, every required question has one, the person's
 * own text is there when they chose to write it and fits its limit, and nothing answers a question that was not asked.
 * A decline is an answer too (the person chose not to answer); that nobody answered in time, or that the run was
 * canceled, is not an answer and is not represented here (see `Hold.ts`).
 */
export const AiAnswerOutcome = {
  Answered: "answered",
  /** The person chose not to answer. */
  Declined: "declined",
} as const;
export type AiAnswerOutcome = (typeof AiAnswerOutcome)[keyof typeof AiAnswerOutcome];
export const AiAnswerOutcomeSchema = z.enum([AiAnswerOutcome.Answered, AiAnswerOutcome.Declined]);

/** The reply to one question: the options chosen, and the person's own text if they wrote one. */
export const AiReplySchema = z
  .strictObject({
    questionId: z.string().min(1),
    chosen: z
      .array(z.string())
      .readonly()
      .default(() => []),
    custom: z.string().nullable().default(null),
  })
  .readonly();
export type AiReply = z.infer<typeof AiReplySchema>;

/** A person's answer to one ask. For an approval, `approved` and `reason`; for questions, `replies`. */
export const AiAnswerSchema = z
  .strictObject({
    askId: z.string().min(1),
    /** Left out (`null`), it is the caller's: the loop fills it in. */
    by: z.string().min(1).nullable().default(null),
    at: z.date(),
    outcome: AiAnswerOutcomeSchema.default(AiAnswerOutcome.Answered),
    approved: z.boolean().nullable().default(null),
    reason: z.string().default(""),
    /** An approved permission: for how long (no longer than it was asked for). */
    duration: AiApprovalDurationSchema.nullable().default(null),
    replies: z
      .array(AiReplySchema)
      .readonly()
      .default(() => []),
  })
  .superRefine((answer, ctx) => {
    if (answer.outcome === AiAnswerOutcome.Declined && (answer.approved !== null || answer.replies.length > 0)) {
      ctx.addIssue({
        code: "custom",
        message: "a declined ask carries no approval and no replies, only a reason",
      });
    }
  })
  .readonly();
export type AiAnswer = z.infer<typeof AiAnswerSchema>;

/** An answer that does not fit its ask; `problems` lists each. */
export class AiAnswerInvalid extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join("; "));
    this.name = "AiAnswerInvalid";
    this.problems = problems;
  }
}

/** `answer`, once it is known to answer `ask`; else `AiAnswerInvalid` naming everything wrong with it. */
export function checkAnswer(
  ask: AiApprovalAsk | AiQuestionAsk,
  answer: AiAnswer,
  limits: AiAskLimits = AiAskLimitsSchema.parse({}),
): AiAnswer {
  const problems: string[] = [];
  if (answer.askId !== ask.id) {
    problems.push(`it answers ${repr(answer.askId)}, not ${repr(ask.id)}`);
  }
  if (answer.outcome === AiAnswerOutcome.Answered) {
    if (ask.kind === "approval") {
      problems.push(...approvalProblems(ask, answer));
    } else {
      if (answer.approved !== null) {
        problems.push("questions are not approved or refused");
      }
      problems.push(...replyProblems(ask, answer, limits));
    }
  }
  if (problems.length > 0) {
    throw new AiAnswerInvalid(problems);
  }
  return answer;
}

/** What an approval's answer must be: yes or no, no replies, and, when approved for a duration, one no wider than asked. */
function approvalProblems(ask: AiApprovalAsk, answer: AiAnswer): string[] {
  const problems: string[] = [];
  if (answer.approved === null) {
    problems.push("an approval is answered yes or no");
  }
  if (answer.replies.length > 0) {
    problems.push("an approval has no replies");
  }
  const asked = aiApprovalDuration(ask);
  if (answer.approved && answer.duration !== null) {
    if (asked === null) {
      problems.push("this approval cannot be given for a duration");
    } else if (durationWidth(answer.duration) > durationWidth(asked)) {
      problems.push(`an approval asked for ${asked} was approved for ${answer.duration}`);
    }
  } else if (answer.duration !== null) {
    problems.push("a refusal has no duration");
  }
  return problems;
}

function replyProblems(ask: AiQuestionAsk, answer: AiAnswer, limits: AiAskLimits): string[] {
  const problems: string[] = [];
  const asked = new Map(ask.questions.map((question) => [question.id, question]));
  const replied = new Set<string>();
  for (const reply of answer.replies) {
    const question = asked.get(reply.questionId);
    if (question === undefined) {
      problems.push(`${repr(reply.questionId)} was not asked`);
      continue;
    }
    if (replied.has(reply.questionId)) {
      problems.push(`${repr(reply.questionId)} is answered twice`);
    }
    replied.add(reply.questionId);
    const known = new Set(question.options.map((option) => option.id));
    const stray = reply.chosen.filter((chosen) => !known.has(chosen));
    if (stray.length > 0) {
      problems.push(`${repr(reply.questionId)}: no such option ${repr(stray)}`);
    }
    if (new Set(reply.chosen).size !== reply.chosen.length) {
      problems.push(`${repr(reply.questionId)}: an option is chosen twice`);
    }
    const custom = reply.custom;
    if (custom !== null && !custom.trim()) {
      problems.push(`${repr(reply.questionId)}: the person's own answer is empty`);
    }
    if (custom !== null && custom.length > limits.maxCustom) {
      problems.push(`${repr(reply.questionId)}: the person's own answer is over ${limits.maxCustom} characters`);
    }
    const given = reply.chosen.length + (custom !== null ? 1 : 0);
    if (given === 0) {
      problems.push(`${repr(reply.questionId)}: the reply chooses nothing and writes nothing`);
    }
    if (!question.multiple && given > 1) {
      problems.push(`${repr(reply.questionId)}: it takes one answer: an option, or the person's own`);
    }
  }
  for (const question of ask.questions) {
    // a place on disk may always be declined: the person may have no such folder, or not want to say
    if (question.required && question.kind !== AiQuestionKind.Path && !replied.has(question.id)) {
      problems.push(`${repr(question.id)} is required and not answered`);
    }
  }
  return problems;
}
