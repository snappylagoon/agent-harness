/**
 * Asking a person: an approval, or questions, and the one check between their answer and anything that uses it.
 *
 * `Asks.ts` is what can be asked, `Answers.ts` what comes back and its check, and `Hold.ts` the wait for a person while
 * they are there. Nothing here knows a tool or an agent: whoever asks says what it is about (`AiAskSubject`) and what it
 * wants back (`context`).
 */
export {
  AiAnswerInvalid,
  AiAnswerOutcome,
  AiAnswerOutcomeSchema,
  AiAnswerSchema,
  AiReplySchema,
  checkAnswer,
} from "./Answers";
export type { AiAnswer, AiReply } from "./Answers";
export {
  AiApprovalAskSchema,
  AiApprovalDuration,
  AiApprovalDurationSchema,
  AiApprovalKind,
  AiApprovalKindSchema,
  AiAskLimitsSchema,
  AiAskOptionSchema,
  AiAskSchema,
  AiAskSubjectSchema,
  AiAskTooLarge,
  AiPathKind,
  AiPathParamsSchema,
  AiQuestionAskSchema,
  AiQuestionKind,
  AiQuestionSchema,
  aiApprovalAccess,
  aiApprovalDuration,
  aiApprovalInput,
  aiApprovalTool,
  askApproval,
  askPermission,
  checkAskLimits,
  durationWidth,
} from "./Asks";
export type {
  AiApprovalAsk,
  AiAsk,
  AiAskLimits,
  AiAskOption,
  AiAskSubject,
  AiPathParams,
  AiQuestion,
  AiQuestionAsk,
} from "./Asks";
export { AiHoldAnswered, AiHoldBroke, AiHoldExpired, AiHoldStopped, hold } from "./Hold";
export type { AiHeld, AiResponder } from "./Hold";
