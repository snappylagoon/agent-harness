/**
 * Operations: the small model calls about a conversation: name it, shrink it, classify, decide, list what to keep.
 *
 *     import { classify, decide, title, summarize, factExtraction } from "./operations";
 *
 *     const label = await classify("bedrock-eu:...haiku", "is this about billing?", { labels: ["billing", "outage", "other"] });
 *
 * Each is one model call with no tools, over any `IAiGenerator`, that returns a typed value (with its usage) or an
 * `AiCallError`: never thrown. The first argument is always a `<provider>:<model>` address. The input is free text,
 * messages or a context. Each has default generation settings (`settings` replaces any) and a default prompt (`prompt`
 * replaces it). `client` is any `IAiGenerator`; without it, the default client for the known providers is built on first
 * use.
 *
 * Not a layer. It sits beside `core/`, `tools/` and `skills/`, imports only `core`, and anything may import it.
 *
 * Python keyword arguments become one options object per operation; Python's `**settings` is `options.settings`
 * (camelCase knobs). `AiDecision` is read as `decision.yes` (Python's `__bool__`). `stop` is an `AbortSignal` or a
 * promise of the reason.
 */

export {
  BUDGET_TOLERANCE,
  COMPACTION_BUDGET,
  TURN_SUMMARY_BUDGET,
  budgetCeiling,
  outputTokensFor,
  summaryBudget,
} from "./Budget";
export type { BudgetOptions, SummaryBudget } from "./Budget";
export { structured, canceled, jsonSchemaOf } from "./Call";
export type { AiOperationOptions, AiStop, AiStructured, StructuredOptions } from "./Call";
export { catalogSelect } from "./Catalog";
export type { CatalogSelectOptions, SelectableSkill, SelectableTool } from "./Catalog";
export { classify, decide } from "./Classify";
export type { ClassifyOptions, DecideOptions } from "./Classify";
export { DEFAULT_KINDS, factExtraction } from "./Facts";
export type { FactExtractionOptions } from "./Facts";
export { AiOperationInputError, TOOL_RESULT_CHARS, escapeTags, saidBlock } from "./Inputs";
export { shown } from "../Truncate";
export type { AiOperationInput, AiRedact, TranscriptOptions } from "./Inputs";
export {
  CATALOG_SELECT_PROMPT,
  CLASSIFY_PROMPT,
  DECIDE_PROMPT,
  PERMISSION_CHECK_PROMPT,
  FACT_EXTRACTION_PROMPT,
  MEMORY_RECALL_PROMPT,
  MEMORY_RESOLVE_PROMPT,
  PREAMBLE,
  SUMMARIZE_PROMPT,
  SUMMARIZE_UPDATE_RULE,
  TITLE_PROMPT,
  TURN_SUMMARY_PROMPT,
} from "./Prompts";
export { memoryRecall } from "./Recall";
export type { KeptFact } from "./Recall";
export { memoryResolve } from "./Resolve";
export {
  AiCatalogSelectionSchema,
  AiClassificationSchema,
  AiDecisionSchema,
  AiFactSchema,
  AiFactsSchema,
  AiOperationResultSchema,
  AiRecallChoiceSchema,
  AiResolutionSchema,
  AiSummarySchema,
  AiTitleSchema,
  AiTurnSummarySchema,
  aiResolutionVerdict,
} from "./Results";
export type {
  AiCatalogSelection,
  AiClassification,
  AiDecision,
  AiFact,
  AiFacts,
  AiOperationResult,
  AiRecallChoice,
  AiResolution,
  AiResolutionVerdict,
  AiSummary,
  AiTitle,
  AiTurnSummary,
} from "./Results";
export {
  OPERATION_ATTEMPT_STATUSES,
  OPERATION_DECIDERS,
  OPERATION_EVENT_KINDS,
  OPERATION_RUN_STATUSES,
  OPERATION_SKIP_REASONS,
  OPERATION_TRIGGERS,
  OperationAttemptSchema,
  OperationAttemptStatus,
  OperationDecidedBy,
  OperationEventKind,
  OperationRunSchema,
  OperationRunStatus,
  OperationSkipReason,
  OperationTrigger,
  OperationUsageSchema,
  RUN_ID_PREFIX,
  API_PURPOSE,
  TURN_PURPOSE,
  DEFAULT_OPERATION_RETENTION_DAYS,
  FEATURES_MAX_CHARS,
  FEATURES_MAX_ITEMS,
  newRunId,
  operationEventKindOf,
  operationPurpose,
  redactFeatures,
} from "./Run";
export { agreementOf, calibrationBins, latencyAndCostOf, percentile, stableJson, valuesAgree } from "./Calibration";
export type { AgreementReport, CalibrationBin, CalibrationSample, LatencyAndCost } from "./Calibration";
export type { OperationAttempt, OperationRun, OperationUsage } from "./Run";
export type { OperationSettings } from "./Settings";
export { summarize } from "./Summarize";
export type { SummarizeOptions } from "./Summarize";
export { ABOUT_CHARS, FIRST_SENTENCE, firstSentence, title } from "./Title";
export type { TitleOptions } from "./Title";
export { turnSummary } from "./TurnSummary";
export type { TurnSummaryOptions } from "./TurnSummary";
export { thresholdForPrecision } from "./Precision";
export type { PrecisionSample } from "./Precision";
