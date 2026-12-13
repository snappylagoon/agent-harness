/** Decision, rerank and extractions kinds: typed builders and parsers over the generated OpenRouter shapes. */

export { BOX_QUESTION, QuestionKind, boxQuestionRefusal, choiceQuestion, decisionsRequest, noulQuestion, scoreQuestion } from "./Questions";
export type { DecisionQuestion } from "./Questions";
export { REFUSAL_ANSWER, confidenceOf, isProbability, readAnswer } from "./Answers";
export type { DecisionReading, DecisionValue } from "./Answers";
export { band, dropBelow, pickAbove, readRerank, rerankRequest } from "./Rerank";
export type { RankedDocument, RerankDocument, RerankReading, ScoreBand } from "./Rerank";
export { FieldKind, extractionsRequest, readExtractions, readField } from "./Extractions";
export type { ExtractionField, FieldReading, FieldValue } from "./Extractions";
export { chatFromStream, chooseDecisionMode, decideWithChat, decisionsFromChat, llmDecisionBackend, llmDecisionChatRequest, llmDecisionPlainRequest } from "./LlmDecider";
export type { ChatCaller, DecisionCallOptions, DecisionHow, DecisionJsonMode, DecisionsOutcome } from "./LlmDecider";
export { readDecisionJson } from "./DecisionReader";
export type { DecisionJsonReading, DecisionParse } from "./DecisionReader";
export { DecisionEligibilityKind, decisionEligibility } from "./Eligibility";
export type { DecisionEligibility } from "./Eligibility";
