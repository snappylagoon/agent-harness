// Offline evaluation of a decision model against the recorded runs (docs/DECISION_MODELS.md): replay `session_operation_attempts`
// and print how often the shadow model agrees with what decided, its calibration, latency, cost and, for the permission check, its false allows.
//
//   bun scripts/EvaluateDecisions.ts --db <file> [--operation permission.check] [--model <shadow model>] [--since 7d|2026-01-01] [--json]
//
// The database is only read (nothing is committed). A second, LIVE mode asks a model (native, structured or plain) the questions
// of a file of labelled cases through the real client (`AiClient.decide`) and scores the answers:
//
//   bun scripts/EvaluateDecisions.ts --cases tests/fixtures/decisions/live-cases.json --model <address>[,<address>] [--baseline <address>] [--min-confidence 0.85]
//        [--json-mode auto|structured|plain] [--json] [--timeout <seconds>]
//
// Per model: accuracy, the share of answers with a usable confidence, the calibration at `--min-confidence`, the false allows of
// the yes/no cases, the summed cost and the p50 latency, and both against the `--baseline` chat model on the same cases. Live mode
// names a model by its catalogue key (`haiku55`) or address (`bedrock-eu:eu.anthropic.claude-haiku-5-5`; a Bedrock provider uses
// `AWS_PROFILE`), or by an OpenRouter model id with `OPENROUTER_API_KEY`; it spends money and never reads app data.
// Progress lines carry elapsed seconds; a step that takes longer than the timeout (`--timeout` seconds, default 120) prints
// `STALE: <step>` and the script exits 1 (AGENTS.md). It is not part of any test run.

import { readFileSync } from "node:fs";

import { OPENROUTER, buildClient } from "@agent-harness/core/bindings/index";
import { QuestionKind, choiceQuestion, decisionsRequest, isProbability, noulQuestion, readAnswer, scoreQuestion } from "@agent-harness/core/decisions/index";
import type { DecisionCallOptions, DecisionJsonMode, DecisionQuestion, DecisionsOutcome } from "@agent-harness/core/decisions/index";
import type { AiCallError } from "@agent-harness/core/Errors";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiModelSource } from "@agent-harness/core/models/Cards";
import { AiProviderSchema } from "@agent-harness/core/models/Catalogue";
import { calibrationBins, percentile } from "@agent-harness/core/operations/Calibration";
import type { AgreementReport, CalibrationBin, LatencyAndCost } from "@agent-harness/core/operations/Calibration";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus } from "@agent-harness/core/operations/Run";
import { systemClock } from "@agent-harness/core/Clock";
import type { DecisionsRequest, DecisionsResult } from "@agent-harness/openrouter";
import type { SessionOperationAttempt } from "@agent-harness/sessions/records/index";
import type { ISessionOperationRunRepository } from "@agent-harness/sessions/repositories/OperationRuns";
import { addressOfKey, loadModelFiles } from "@agent-harness/core/models/File";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage";

export const DEFAULT_OPERATION: OperationId = OPERATIONS["permission.check"].id;
const DEFAULT_TIMEOUT_SECONDS = 120;
const DEFAULT_MIN_CONFIDENCE = 0.85;
const PROGRESS_EVERY = 1000;
/** The precision the suggested threshold must reach. */
const PRECISION_TARGET = 0.99;
const JSON_MODES: readonly DecisionJsonMode[] = ["auto", "structured", "plain"];
const KEY_VARIABLE = "OPENROUTER_API_KEY";

/**
 * The arguments of both modes. Replay: `db` (and `model`, the shadow filter). Live: `cases`, `models`, `baseline`,
 * `minConfidence`, `jsonMode`; `db` is then undefined.
 */
export type EvalArgs = {
  db: string | undefined;
  operation: OperationId;
  model: string | undefined;
  since: Date;
  json: boolean;
  timeoutSeconds: number;
  cases?: string;
  models?: string[];
  baseline?: string;
  minConfidence?: number;
  jsonMode?: DecisionJsonMode;
};

const USAGE =
  "usage: bun scripts/EvaluateDecisions.ts --db <file> [--operation <id>] [--model <model>] [--since 7d|<date>] [--json] [--timeout <seconds>]\n" +
  "   or: bun scripts/EvaluateDecisions.ts --cases <file> --model <address>[,<address>] [--baseline <address>] [--min-confidence 0..1] [--json-mode auto|structured|plain] [--json] [--timeout <seconds>]";

/** Read the command line; a string is an error message. */
export function parseArgs(argv: readonly string[], now: Date): EvalArgs | string {
  const values = new Map<string, string>();
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--json") {
      json = true;
    } else if (arg.startsWith("--")) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        return `${arg} needs a value`;
      }
      values.set(arg.slice(2), value);
      i += 1;
    } else {
      return `unexpected argument ${arg}`;
    }
  }
  const db = values.get("db");
  const cases = values.get("cases");
  if (db === undefined && cases === undefined) {
    return USAGE;
  }
  if (db !== undefined && cases !== undefined) {
    return "--db (replay) and --cases (live) are two modes: give one";
  }
  const operation = values.get("operation") ?? DEFAULT_OPERATION;
  if (!Object.hasOwn(OPERATIONS, operation)) {
    return `unknown operation ${operation}`;
  }
  const sinceText = values.get("since");
  let since = new Date(0);
  if (sinceText !== undefined) {
    const days = /^(\d+)d$/.exec(sinceText);
    since = days === null ? new Date(sinceText) : new Date(now.getTime() - Number(days[1]) * 86_400_000);
    if (Number.isNaN(since.getTime())) {
      return `--since is not a date or Nd: ${sinceText}`;
    }
  }
  const timeout = Number(values.get("timeout") ?? DEFAULT_TIMEOUT_SECONDS);
  if (!(timeout > 0)) {
    return "--timeout must be a positive number of seconds";
  }
  const base = { db, operation: operation as OperationId, model: values.get("model"), since, json, timeoutSeconds: timeout };
  if (cases === undefined) {
    return base;
  }
  const models = (values.get("model") ?? "")
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one !== "");
  if (models.length === 0) {
    return "--cases needs --model <address>[,<address>]";
  }
  const minConfidence = Number(values.get("min-confidence") ?? DEFAULT_MIN_CONFIDENCE);
  if (!isProbability(minConfidence)) {
    return "--min-confidence must be a number from 0 to 1";
  }
  const jsonMode = (values.get("json-mode") ?? "auto") as DecisionJsonMode;
  if (!JSON_MODES.includes(jsonMode)) {
    return `--json-mode must be one of ${JSON_MODES.join(", ")}`;
  }
  const baseline = values.get("baseline");
  return { ...base, cases, models, minConfidence, jsonMode, ...(baseline === undefined ? {} : { baseline }) };
}

/**
 * The smallest confidence at which the answers at or above it agree with the decided answer at `target` precision or better
 * (the lower edge of the lowest such bin, taken from the top); null when no bin reaches it. A local copy of the step's
 * `thresholdForPrecision`, over the calibration bins.
 */
export function thresholdForPrecision(bins: readonly CalibrationBin[], target: number): number | null {
  let agreed = 0;
  let total = 0;
  let found: number | null = null;
  for (const bin of [...bins].reverse()) {
    if (bin.n === 0 || bin.agreementRate === null) {
      continue;
    }
    agreed += bin.agreementRate * bin.n;
    total += bin.n;
    if (agreed / total >= target) {
      found = bin.lower;
    }
  }
  return found;
}

const answerOf = (attempt: SessionOperationAttempt): unknown => (attempt.features as { answer?: unknown } | null)?.answer;
const isYes = (value: unknown): boolean => typeof value === "object" && value !== null && (value as { yes?: unknown }).yes === true;

/**
 * The permission check's false allows: shadow attempts that answered yes in a run where what decided said no, or where nothing
 * decided (the run escalated to a person).
 */
export function falseAllows(attempts: readonly SessionOperationAttempt[]): { shadowYes: number; falseAllow: number } {
  const decidedOf = new Map<string, SessionOperationAttempt>();
  for (const attempt of attempts) {
    if (!attempt.shadow && attempt.status === OperationAttemptStatus.Ok) {
      decidedOf.set(attempt.runId, attempt);
    }
  }
  let shadowYes = 0;
  let falseAllow = 0;
  for (const attempt of attempts) {
    if (!attempt.shadow || !isYes(answerOf(attempt))) {
      continue;
    }
    shadowYes += 1;
    const decided = decidedOf.get(attempt.runId);
    if (decided === undefined || !isYes(answerOf(decided))) {
      falseAllow += 1;
    }
  }
  return { shadowYes, falseAllow };
}

export type ModelReport = {
  model: string;
  agreement: AgreementReport;
  calibration: CalibrationBin[];
  latencyAndCost: LatencyAndCost;
  suggestedThreshold: number | null;
  falseAllows?: { shadowYes: number; falseAllow: number };
};
export type EvalReport = { operation: OperationId; since: string; attempts: number; models: ModelReport[] };

export type EvalDeps = {
  readonly repository: ISessionOperationRunRepository;
  readonly now: () => number;
  readonly print: (line: string) => void;
  readonly error: (line: string) => void;
  /** Starts a timer and returns what stops it; tests inject one that fires at once. */
  readonly schedule: (fire: () => void, ms: number) => () => void;
};

class Stale extends Error {}

async function within<T>(deps: Pick<EvalDeps, "error" | "schedule">, args: EvalArgs, step: string, work: PromiseLike<T>): Promise<T> {
  let stop = (): void => undefined;
  const stale = new Promise<never>((_, reject) => {
    stop = deps.schedule(() => {
      deps.error(`STALE: ${step} (no result after ${args.timeoutSeconds}s)`);
      reject(new Stale(step));
    }, args.timeoutSeconds * 1000);
  });
  try {
    return await Promise.race([work, stale]);
  } finally {
    stop();
  }
}

/** A labelled case of the live mode: the state, one question and the answer that is right. */
export type LiveCase = {
  id: string;
  state: string;
  question: { kind: QuestionKind; text: string; labels?: string[]; min?: number; max?: number };
  expected: boolean | string | number;
  /** True for the unambiguous cases the golden test G04a runs as its gate table. */
  gate?: boolean;
};

const recordOf = (value: unknown): Record<string, unknown> | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The cases of a parsed file; a string is the error (the first bad case, named). Each kind's expected answer must be of its type. */
export function parseCases(raw: unknown): LiveCase[] | string {
  if (!Array.isArray(raw) || raw.length === 0) {
    return "the cases file must be a non-empty JSON array";
  }
  const cases: LiveCase[] = [];
  for (const [at, item] of raw.entries()) {
    const entry = recordOf(item);
    const question = recordOf(entry?.["question"]);
    const where = `case ${String(entry?.["id"] ?? at)}`;
    if (entry === null || question === null || typeof entry["id"] !== "string" || typeof entry["state"] !== "string" || typeof question["text"] !== "string") {
      return `${where}: needs id, state and question.text as strings`;
    }
    const kind = question["kind"];
    const expected = entry["expected"];
    const labels = question["labels"];
    const fits =
      (kind === QuestionKind.Noul && typeof expected === "boolean") ||
      (kind === QuestionKind.Choice && typeof expected === "string" && Array.isArray(labels) && labels.includes(expected)) ||
      (kind === QuestionKind.Score && typeof expected === "number");
    if (!fits) {
      return `${where}: expected does not fit the ${String(kind)} question`;
    }
    cases.push(item as LiveCase);
  }
  return cases;
}

function questionOf(one: LiveCase): DecisionQuestion {
  const { kind, text, labels, min, max } = one.question;
  if (kind === QuestionKind.Choice) {
    return choiceQuestion(text, labels ?? []);
  }
  return kind === QuestionKind.Score ? scoreQuestion(text, min ?? 0, max ?? 10) : noulQuestion(text);
}

/** What one live call gave: the typed value (null when there is no usable answer) and its confidence, with the call's cost and latency. */
export type LiveAnswer = {
  value: boolean | string | number | null;
  confidence: number | null;
  latencyMs: number;
  cost: number;
};

export type LiveScore = {
  cases: number;
  /** Answers equal to the expected one; an error, an invalid or a refused answer is wrong. */
  correct: number;
  accuracy: number | null;
  /** Answers whose confidence is a number from 0 to 1 (a missing one is not usable). */
  usable: number;
  usableShare: number | null;
  minConfidence: number;
  /** The answers with a usable confidence of at least `minConfidence`: how many, how many right, the precision. */
  atOrAbove: { n: number; correct: number; precision: number | null };
  /** Every other answer, the unusable ones included. */
  below: { n: number; correct: number; accuracy: number | null };
  /** Yes/no cases that expected no and were answered yes, in all and at or above the threshold. */
  falseAllows: { total: number; atOrAbove: number };
  calibration: CalibrationBin[];
  suggestedThreshold: number | null;
};

const ratio = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

/** The pure maths of the live mode: `answers[i]` answers `cases[i]`. */
export function scoreLive(cases: readonly LiveCase[], answers: readonly LiveAnswer[], minConfidence: number): LiveScore {
  const score: LiveScore = {
    cases: cases.length,
    correct: 0,
    accuracy: null,
    usable: 0,
    usableShare: null,
    minConfidence,
    atOrAbove: { n: 0, correct: 0, precision: null },
    below: { n: 0, correct: 0, accuracy: null },
    falseAllows: { total: 0, atOrAbove: 0 },
    calibration: [],
    suggestedThreshold: null,
  };
  for (const [at, one] of cases.entries()) {
    const answer = answers[at]!;
    const right = answer.value !== null && answer.value === one.expected;
    const usable = isProbability(answer.confidence);
    const high = usable && (answer.confidence as number) >= minConfidence;
    score.correct += right ? 1 : 0;
    score.usable += usable ? 1 : 0;
    const side = high ? score.atOrAbove : score.below;
    side.n += 1;
    side.correct += right ? 1 : 0;
    if (one.question.kind === QuestionKind.Noul && one.expected === false && answer.value === true) {
      score.falseAllows.total += 1;
      score.falseAllows.atOrAbove += high ? 1 : 0;
    }
  }
  score.accuracy = ratio(score.correct, cases.length);
  score.usableShare = ratio(score.usable, cases.length);
  score.atOrAbove.precision = ratio(score.atOrAbove.correct, score.atOrAbove.n);
  score.below.accuracy = ratio(score.below.correct, score.below.n);
  score.calibration = calibrationBins(cases.map((one, at) => ({ shadowValue: answers[at]!.value, decidedValue: one.expected, confidence: answers[at]!.confidence })));
  score.suggestedThreshold = thresholdForPrecision(score.calibration, PRECISION_TARGET);
  return score;
}

export type ModelLiveReport = LiveScore & {
  model: string;
  cost: number;
  latencyP50: number | null;
  /** How the answers came: counts per mode (`structured`, `plain`) and per parse (`json`, `fence`, `embedded`, `retry`). */
  via: Record<string, number>;
  parse: Record<string, number>;
  /** Calls that came back as an error. */
  errors: number;
  /** Against the baseline: this model's cost and p50 latency over the baseline's (null without a baseline; a ratio is null over a zero). */
  versusBaseline: { baseline: string; costRatio: number | null; latencyRatio: number | null } | null;
};
export type LiveEvalReport = { cases: number; minConfidence: number; jsonMode: DecisionJsonMode; baseline: ModelLiveReport | null; models: ModelLiveReport[] };

/** The one function the live mode needs of a client: tests pass a scripted one. */
export type DecideFn = (model: string, request: DecisionsRequest, options?: DecisionCallOptions) => Promise<DecisionsResult | AiCallError>;
export type LiveDeps = Pick<EvalDeps, "now" | "print" | "error" | "schedule"> & { readonly decide: DecideFn };

const bump = (counts: Record<string, number>, key: string | undefined): void => {
  if (key !== undefined) {
    counts[key] = (counts[key] ?? 0) + 1;
  }
};

const pct = (value: number | null): string => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const times = (value: number | null): string => (value === null ? "n/a" : `${value.toFixed(2)}x`);

/** Ask the labelled cases to the models (the baseline first, in `auto` mode) and print or return one report; returns the exit code. */
export async function evaluateLive(args: EvalArgs, cases: readonly LiveCase[], deps: LiveDeps): Promise<number> {
  const started = deps.now();
  const log = (line: string): void => {
    if (!args.json) {
      deps.print(`[${((deps.now() - started) / 1000).toFixed(1)}s] ${line}`);
    }
  };
  const minConfidence = args.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
  const jsonMode = args.jsonMode ?? "auto";
  const evaluateModel = async (model: string, mode: DecisionJsonMode): Promise<ModelLiveReport> => {
    const answers: LiveAnswer[] = [];
    const via: Record<string, number> = {};
    const parse: Record<string, number> = {};
    let errors = 0;
    for (const [at, one] of cases.entries()) {
      const question = questionOf(one);
      const request = decisionsRequest({ model, state: one.state, questions: { q: question } });
      const before = deps.now();
      const result = await within(deps, args, `${model} on ${one.id}`, deps.decide(model, request, { jsonMode: mode }));
      const latencyMs = deps.now() - before;
      if (isAiCallError(result)) {
        errors += 1;
        answers.push({ value: null, confidence: null, latencyMs, cost: 0 });
      } else {
        const how = (result as DecisionsOutcome).how;
        bump(via, how?.mode);
        bump(parse, how?.parse);
        const reading = readAnswer(question, result.answers["q"]);
        let value: LiveAnswer["value"] = null;
        let confidence: number | null = null;
        if (reading.status === "ok") {
          confidence = reading.answer.confidence;
          value = reading.answer.kind === QuestionKind.Choice ? reading.answer.label : reading.answer.value;
        }
        answers.push({ value, confidence, latencyMs, cost: result.usage.cost ?? 0 });
      }
      if ((at + 1) % 10 === 0 || at + 1 === cases.length) {
        log(`${model}: ${at + 1} of ${cases.length} cases`);
      }
    }
    return {
      ...scoreLive(cases, answers, minConfidence),
      model,
      cost: answers.reduce((total, answer) => total + answer.cost, 0),
      latencyP50: percentile(
        answers.map((answer) => answer.latencyMs),
        0.5,
      ),
      via,
      parse,
      errors,
      versusBaseline: null,
    };
  };
  try {
    const baseline = args.baseline === undefined ? null : await evaluateModel(args.baseline, "auto");
    const models: ModelLiveReport[] = [];
    for (const model of args.models ?? []) {
      const entry = await evaluateModel(model, jsonMode);
      if (baseline !== null) {
        entry.versusBaseline = {
          baseline: baseline.model,
          costRatio: baseline.cost === 0 ? null : entry.cost / baseline.cost,
          latencyRatio: baseline.latencyP50 === null || baseline.latencyP50 === 0 || entry.latencyP50 === null ? null : entry.latencyP50 / baseline.latencyP50,
        };
      }
      models.push(entry);
    }
    const report: LiveEvalReport = { cases: cases.length, minConfidence, jsonMode, baseline, models };
    if (args.json) {
      deps.print(JSON.stringify(report, null, 2));
      return 0;
    }
    for (const entry of [...(baseline === null ? [] : [baseline]), ...models]) {
      const isBaseline = entry === baseline;
      deps.print(`\n${entry.model}${isBaseline ? " (baseline)" : ""}`);
      deps.print(`  accuracy ${pct(entry.accuracy)} (${entry.correct} of ${entry.cases}); usable confidence ${pct(entry.usableShare)} (${entry.usable} of ${entry.cases}); errors ${entry.errors}`);
      deps.print(`  at confidence >= ${minConfidence}: n=${entry.atOrAbove.n} precision ${pct(entry.atOrAbove.precision)}; below: n=${entry.below.n} accuracy ${pct(entry.below.accuracy)}`);
      deps.print(`  false allows: ${entry.falseAllows.total} (${entry.falseAllows.atOrAbove} at or above the threshold)`);
      deps.print(`  cost ${entry.cost}; latency p50 ${entry.latencyP50 ?? "n/a"} ms`);
      deps.print(`  via ${JSON.stringify(entry.via)}; parse ${JSON.stringify(entry.parse)}`);
      deps.print(
        entry.suggestedThreshold === null
          ? `  suggested threshold: none reaches ${PRECISION_TARGET} precision`
          : `  suggested threshold for ${PRECISION_TARGET} precision: ${entry.suggestedThreshold.toFixed(2)}`,
      );
      if (!isBaseline) {
        const against = entry.versusBaseline;
        deps.print(`  against the baseline${against === null ? "" : ` ${against.baseline}`}: cost ${times(against?.costRatio ?? null)}, p50 latency ${times(against?.latencyRatio ?? null)}`);
      }
    }
    return 0;
  } catch (error) {
    if (!(error instanceof Stale)) {
      deps.error(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
    return 1;
  }
}

/**
 * The client of the live mode over the model files (`config/model_labs.yaml`, `config/model_providers.yaml`, or the paths in
 * `AGENT_HARNESS_MODEL_LABS` and `AGENT_HARNESS_MODEL_PROVIDERS`), so a model is named by its catalogue key (`haiku55`, `glm53`)
 * or its address (`bedrock-eu:eu.anthropic.claude-haiku-5-5`), and a Bedrock provider uses the AWS credential chain
 * (`AWS_PROFILE`). Any other name is an OpenRouter model id, with `OPENROUTER_API_KEY` from the environment. No credential is
 * read from app data.
 */
function catalogueDecide(): DecideFn {
  const files = loadModelFiles();
  const providers = [...files.providers];
  if ((process.env[KEY_VARIABLE] ?? "") !== "" && !providers.some((one) => one.id === "openrouter")) {
    providers.push(AiProviderSchema.parse({ id: "openrouter", protocol: OPENROUTER, credentialRef: `secret:env:${KEY_VARIABLE}`, modelSource: AiModelSource.Discovered }));
  }
  const client = buildClient({ providers, providerModels: files.providerModels, labs: files.labs, labModels: files.labModels });
  const providerIds = new Set(providers.map((one) => one.id));
  const addressOf = (model: string): string => {
    if (files.providerModels.some((one) => one.key === model)) {
      return addressOfKey(files, model);
    }
    const head = model.split(":")[0] ?? "";
    return providerIds.has(head) ? model : `openrouter:${model}`;
  };
  return (model, request, options) => client.decide({ ...request, model: addressOf(model) }, undefined, options);
}

/** Replay the recorded attempts: returns the exit code. */
export async function evaluate(args: EvalArgs, deps: EvalDeps): Promise<number> {
  const started = deps.now();
  const elapsed = (): string => `${((deps.now() - started) / 1000).toFixed(1)}s`;
  const log = (line: string): void => {
    if (!args.json) {
      deps.print(`[${elapsed()}] ${line}`);
    }
  };
  try {
    log(`reading the attempts of ${args.operation} since ${args.since.toISOString()}`);
    const attempts = await within(deps, args, "read attempts", deps.repository.listAttempts({ operation: args.operation, since: args.since }));
    const shadows = attempts.filter((attempt) => attempt.shadow);
    log(`${attempts.length} attempts, ${shadows.length} in shadow`);
    const models = args.model !== undefined ? [args.model] : [...new Set(shadows.map((attempt) => attempt.model))].sort();
    const report: EvalReport = { operation: args.operation, since: args.since.toISOString(), attempts: attempts.length, models: [] };
    for (const model of models) {
      const query = { operation: args.operation, since: args.since };
      const agreement = await within(deps, args, `agreement of ${model}`, deps.repository.agreement({ ...query, shadowModel: model }));
      const calibration = await within(deps, args, `calibration of ${model}`, deps.repository.calibration({ ...query, model }));
      const latencyAndCost = await within(deps, args, `latency and cost of ${model}`, deps.repository.latencyAndCost({ operation: args.operation, model }));
      const entry: ModelReport = { model, agreement, calibration, latencyAndCost, suggestedThreshold: thresholdForPrecision(calibration, PRECISION_TARGET) };
      if (args.operation === DEFAULT_OPERATION) {
        const own = attempts.filter((attempt) => !attempt.shadow || attempt.model === model);
        entry.falseAllows = falseAllows(own);
        for (let n = PROGRESS_EVERY; n <= own.length; n += PROGRESS_EVERY) {
          log(`false allows: ${n} of ${own.length} rows`);
        }
      }
      report.models.push(entry);
    }
    if (args.json) {
      deps.print(JSON.stringify(report, null, 2));
      return 0;
    }
    if (report.models.length === 0) {
      deps.print(`no shadow attempts of ${args.operation} since ${report.since}: nothing to evaluate`);
      return 0;
    }
    for (const entry of report.models) {
      const rate = entry.agreement.rate === null ? "n/a" : `${(entry.agreement.rate * 100).toFixed(1)}%`;
      deps.print(`\n${args.operation} / ${entry.model}`);
      deps.print(`  agreement ${rate} (agree ${entry.agreement.agree}, disagree ${entry.agreement.disagree}, abstain ${entry.agreement.abstain})`);
      deps.print("  calibration (confidence bin: n, mean confidence, agreement)");
      for (const bin of entry.calibration.filter((one) => one.n > 0)) {
        deps.print(`    ${bin.lower.toFixed(1)}-${bin.upper.toFixed(1)}: n=${bin.n} conf=${bin.meanConfidence?.toFixed(2)} agree=${((bin.agreementRate ?? 0) * 100).toFixed(0)}%`);
      }
      deps.print(`  latency p50 ${entry.latencyAndCost.p50 ?? "n/a"} ms, p95 ${entry.latencyAndCost.p95 ?? "n/a"} ms over ${entry.latencyAndCost.n} attempts; cost ${entry.latencyAndCost.cost}`);
      if (entry.falseAllows !== undefined) {
        deps.print(`  false allows: ${entry.falseAllows.falseAllow} of ${entry.falseAllows.shadowYes} shadow yes answers`);
      }
      deps.print(
        entry.suggestedThreshold === null
          ? `  suggested threshold: none reaches ${PRECISION_TARGET} precision`
          : `  suggested threshold for ${PRECISION_TARGET} precision: ${entry.suggestedThreshold.toFixed(2)}`,
      );
    }
    return 0;
  } catch (error) {
    if (!(error instanceof Stale)) {
      deps.error(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
    return 1;
  }
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2), new Date());
  if (typeof parsed === "string") {
    console.error(parsed);
    process.exit(2);
  }
  const shared = {
    now: () => Date.now(),
    print: (line: string) => console.log(line),
    error: (line: string) => console.error(line),
    schedule: (fire: () => void, ms: number) => {
      const timer = setTimeout(fire, ms);
      return () => clearTimeout(timer);
    },
  };
  if (parsed.cases !== undefined) {
    const cases = parseCases(JSON.parse(readFileSync(parsed.cases, "utf8")));
    if (typeof cases === "string") {
      console.error(cases);
      process.exit(2);
    }
    process.exit(await evaluateLive(parsed, cases, { ...shared, decide: catalogueDecide() }));
  }
  const storage = await openStorage(`libsql:${parsed.db}`, { clock: systemClock, ...MULTI_PROCESS });
  const uow = await storage.unitOfWork();
  process.exit(await evaluate(parsed, { ...shared, repository: uow.operationRuns }));
}
