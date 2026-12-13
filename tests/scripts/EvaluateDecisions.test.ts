import { describe, expect, test } from "bun:test";

import { requestError } from "@agent-harness/core/bindings/Errors";
import { AiClient } from "@agent-harness/core/Client";
import type { ChatResult } from "@agent-harness/core/converters/Converter";
import { QuestionKind } from "@agent-harness/core/decisions/index";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { IAiBinding } from "@agent-harness/core/Execution";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { AiLabModelSchema, AiLabSchema, AiProviderModelSchema } from "@agent-harness/core/models/Cards";
import { AiProviderSchema, InMemoryCatalogue, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationRunStatus, OperationTrigger, newRunId } from "@agent-harness/core/operations/Run";
import { newSessionOperationAttempt, newSessionOperationRun } from "@agent-harness/sessions/records/index";
import { START, fresh, seedSession } from "../db/support";
import { evaluate, evaluateLive, parseArgs, parseCases, scoreLive, thresholdForPrecision } from "../../scripts/EvaluateDecisions";
import type { DecideFn, EvalArgs, EvalDeps, LiveAnswer, LiveCase } from "../../scripts/EvaluateDecisions";

const CHECK = OPERATIONS["permission.check"].id;
const ASPECT = OPERATIONS["permission.check"].aspect;
const yes = { yes: true };
const no = { yes: false };

async function seeded(rows: { shadow: unknown; decided: unknown; confidence: number }[]) {
  const made = fresh();
  const { session, timeline } = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  for (const row of rows) {
    const run = newSessionOperationRun({
      id: newRunId(),
      tenant: "acme",
      sessionId: session.id,
      timelineId: timeline.id,
      aspect: ASPECT,
      operation: CHECK,
      trigger: OperationTrigger.Turn,
      status: OperationRunStatus.Ok,
      settingsDigest: "s",
      inputDigest: "i",
      startedAt: START,
      result: row.decided,
    });
    await made.uow.operationRuns.insertRun(run, [
      newSessionOperationAttempt({ runId: run.id, n: 1, endpoint: "chat", model: "llm", status: "ok", features: { answer: row.decided } }),
      newSessionOperationAttempt({ runId: run.id, n: 2, endpoint: "decision", model: "small", status: "shadow", shadow: true, confidence: row.confidence, latencyMs: 40, features: { answer: row.shadow } }),
    ]);
  }
  return made.uow.operationRuns;
}

function run(repository: Awaited<ReturnType<typeof seeded>>, args: Partial<EvalArgs> = {}, fire = false) {
  const out: string[] = [];
  const err: string[] = [];
  let clock = 0;
  const deps: EvalDeps = {
    repository,
    now: () => (clock += 1000),
    print: (line) => out.push(line),
    error: (line) => err.push(line),
    schedule: (fn) => {
      if (fire) {
        fn();
      }
      return () => undefined;
    },
  };
  const all: EvalArgs = { db: "x", operation: CHECK, model: undefined, since: new Date(0), json: false, timeoutSeconds: 5, ...args };
  return evaluate(all, deps).then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
}

describe("the decision evaluation script", () => {
  test("it prints agreement, calibration, latency and the false allows, and suggests a threshold", async () => {
    const repository = await seeded([
      { shadow: yes, decided: yes, confidence: 0.99 },
      { shadow: yes, decided: yes, confidence: 0.98 },
      { shadow: yes, decided: no, confidence: 0.55 },
      { shadow: no, decided: no, confidence: 0.1 },
    ]);
    const { code, out } = await run(repository);
    expect(code).toBe(0);
    expect(out).toContain("agreement 75.0% (agree 3, disagree 1, abstain 0)");
    expect(out).toContain("0.9-1.0: n=2");
    expect(out).toContain("latency p50 40 ms");
    expect(out).toContain("false allows: 1 of 3 shadow yes answers");
    expect(out).toContain("suggested threshold for 0.99 precision: 0.90");
  });

  test("--json gives one report object", async () => {
    const repository = await seeded([{ shadow: yes, decided: yes, confidence: 0.9 }]);
    const { out } = await run(repository, { json: true });
    const report = JSON.parse(out);
    expect(report.models[0]).toMatchObject({ model: "small", agreement: { agree: 1, rate: 1 }, falseAllows: { shadowYes: 1, falseAllow: 0 } });
  });

  test("an empty database has nothing to evaluate and is not an error", async () => {
    const { code, out } = await run(await seeded([]));
    expect(code).toBe(0);
    expect(out).toContain("nothing to evaluate");
  });

  test("a step that does not answer in time prints STALE and exits non-zero", async () => {
    const { code, err } = await run(await seeded([{ shadow: yes, decided: yes, confidence: 0.9 }]), {}, true);
    expect(code).toBe(1);
    expect(err).toContain("STALE: read attempts");
  });

  test("the arguments: --db is required, --since takes days or a date, an unknown operation is refused", () => {
    const now = new Date("2026-01-10T00:00:00Z");
    expect(typeof parseArgs([], now)).toBe("string");
    expect(typeof parseArgs(["--db", "a", "--operation", "nope"], now)).toBe("string");
    expect(parseArgs(["--db", "a", "--since", "7d"], now)).toMatchObject({ since: new Date("2026-01-03T00:00:00Z"), operation: CHECK });
    expect(parseArgs(["--db", "a", "--since", "2026-01-02", "--json"], now)).toMatchObject({ json: true, since: new Date("2026-01-02") });
  });

  test("the threshold is the lowest bin edge from the top that keeps the precision", () => {
    const bin = (lower: number, n: number, agreementRate: number) => ({ lower, upper: lower + 0.1, n, meanConfidence: lower, agreementRate });
    expect(thresholdForPrecision([bin(0.5, 10, 0.5), bin(0.8, 10, 1), bin(0.9, 10, 1)], 0.99)).toBe(0.8);
    expect(thresholdForPrecision([bin(0.9, 10, 0.5)], 0.99)).toBeNull();
  });
});

// ---- the live mode: labelled cases through the real client, with a scripted chat binding (no network) ----

const plainCard = textInTextOut({ contextTokens: 8000, outputTokens: 1000 });
const structuredCard = textInTextOut({ contextTokens: 8000, outputTokens: 1000, structured: true });
const noulCase = (id: string, expected: boolean): LiveCase => ({ id, state: "s", question: { kind: QuestionKind.Noul, text: "ok?" }, expected });
const ERROR_REPLY = "<binding error>";

const chatResult = (content: string): ChatResult =>
  ({
    id: "c",
    object: "chat.completion",
    created: 0,
    model: "m",
    system_fingerprint: null,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }) as ChatResult;

/** A decide function over a real AiClient whose chat binding answers each model's calls with its replies, in order. */
function clientDecide(replies: Record<string, string[]>): DecideFn {
  const queues = new Map(Object.entries(replies).map(([model, texts]) => [model, [...texts]]));
  const binding: IAiBinding = {
    shape: BINDING_SHAPE_CHAT,
    async *stream() {},
    async generate(chat) {
      const next = queues.get(`p:${chat.model}`)?.shift() ?? ERROR_REPLY;
      return next === ERROR_REPLY ? requestError(AiErrorCode.InvalidOutput, "the binding failed") : chatResult(next);
    },
  };
  const lab = (id: string, card: typeof plainCard) => AiLabModelSchema.parse({ id, labId: "lab", name: id, settings: modelSettingsOf(card) });
  const catalogue = new InMemoryCatalogue({
    labs: [AiLabSchema.parse({ id: "lab", name: "Lab" })],
    labModels: [lab("plain", plainCard), lab("structured", structuredCard)],
    providers: [AiProviderSchema.parse({ id: "p", protocol: "p" })],
    providerModels: ["plain", "structured"].map((id) => AiProviderModelSchema.parse({ providerId: "p", id, labModelId: id })),
  });
  const client = new AiClient(catalogue, () => binding);
  return (model, request, options) => client.decide({ ...request, model }, undefined, options);
}

function runLive(decide: DecideFn, args: Partial<EvalArgs>, cases: LiveCase[], fire = false) {
  const out: string[] = [];
  const err: string[] = [];
  let clock = 0;
  const all: EvalArgs = { db: undefined, operation: CHECK, model: undefined, since: new Date(0), json: true, timeoutSeconds: 5, cases: "f", models: ["p:plain"], ...args };
  return evaluateLive(all, cases, {
    decide,
    now: () => (clock += 1),
    print: (line) => out.push(line),
    error: (line) => err.push(line),
    schedule: (fn) => {
      if (fire) {
        fn();
      }
      return () => undefined;
    },
  }).then((code) => ({ code, out: out.join("\n"), err: err.join("\n") }));
}

describe("the live evaluation of a model through the client", () => {
  const fence = (body: string) => "```json\n" + body + "\n```";
  const plainReplies = [
    '{"q": {"answer": true, "probability": 0.95}}',
    fence('{"q": {"answer": false, "probability": 0.1}}'),
    "Sure, here it is:\n" + fence('{"q": {"answer": true, "probability": 0.7}}') + "\nHope it helps.",
    '{"q": {"answer": true}}',
    "I think yes",
    "still no json",
    ERROR_REPLY,
  ];
  const cases = [noulCase("a", true), noulCase("b", false), noulCase("c", true), noulCase("d", false), noulCase("e", true), noulCase("f", false)];

  test("a plain model's replies are scored: accuracy, usable confidence, the threshold split, errors and how each was read", async () => {
    const { code, out } = await runLive(clientDecide({ "p:plain": plainReplies }), { minConfidence: 0.85 }, cases);
    expect(code).toBe(0);
    const [report] = JSON.parse(out).models;
    expect(report).toMatchObject({
      model: "p:plain",
      cases: 6,
      correct: 3,
      accuracy: 0.5,
      usable: 3,
      usableShare: 0.5,
      atOrAbove: { n: 2, correct: 2, precision: 1 },
      below: { n: 4, correct: 1, accuracy: 0.25 },
      falseAllows: { total: 0, atOrAbove: 0 },
      errors: 2,
      via: { plain: 4 },
    });
    expect(report.parse).toEqual({ json: 2, fence: 2 });
  });

  test("a structured model is asked through the structured mode", async () => {
    const decide = clientDecide({ "p:structured": ['{"q": {"answer": true, "probability": 0.9}}'] });
    const { out } = await runLive(decide, { models: ["p:structured"] }, [noulCase("a", true)]);
    expect(JSON.parse(out).models[0]).toMatchObject({ accuracy: 1, via: { structured: 1 } });
  });

  test("the text output has a line per model with the calibration and the baseline columns", async () => {
    const { out } = await runLive(clientDecide({ "p:plain": plainReplies }), { json: false }, cases);
    expect(out).toContain("accuracy 50.0% (3 of 6); usable confidence 50.0% (3 of 6); errors 2");
    expect(out).toContain("at confidence >= 0.85: n=2 precision 100.0%; below: n=4 accuracy 25.0%");
    expect(out).toContain("against the baseline: cost n/a, p50 latency n/a");
    expect(out).toMatch(/\[\d+\.\ds\] p:plain: 6 of 6 cases/);
  });

  test("the baseline is asked the same cases and the model is compared with it", async () => {
    const decide: DecideFn = async (model) =>
      ({ model, answers: { q: { type: "noul", noul: 0.9 } }, usage: { input_tokens: 1, output_tokens: 1, cost: model === "p:big" ? 0.002 : 0.0002 } }) as never;
    const { out } = await runLive(decide, { baseline: "p:big", models: ["p:small"] }, [noulCase("a", true), noulCase("b", true)]);
    const report = JSON.parse(out);
    expect(report.baseline).toMatchObject({ model: "p:big", cost: 0.004, accuracy: 1 });
    expect(report.models[0].versusBaseline.baseline).toBe("p:big");
    expect(report.models[0].versusBaseline.costRatio).toBeCloseTo(0.1);
  });

  test("a call that never answers prints STALE and exits non-zero", async () => {
    const { code, err } = await runLive(() => new Promise(() => undefined), {}, [noulCase("a", true)], true);
    expect(code).toBe(1);
    expect(err).toContain("STALE: p:plain on a");
  });
});

describe("scoreLive", () => {
  const answer = (value: LiveAnswer["value"], confidence: number | null): LiveAnswer => ({ value, confidence, latencyMs: 1, cost: 0 });
  test.each([
    ["no cases", [], [], { cases: 0, accuracy: null, usableShare: null, atOrAbove: { n: 0, correct: 0, precision: null } }],
    ["all below the threshold", [noulCase("a", true)], [answer(true, 0.6)], { accuracy: 1, atOrAbove: { n: 0, correct: 0, precision: null }, below: { n: 1, correct: 1, accuracy: 1 } }],
    ["a false allow at the threshold", [noulCase("a", false)], [answer(true, 0.85)], { accuracy: 0, falseAllows: { total: 1, atOrAbove: 1 }, atOrAbove: { n: 1, correct: 0, precision: 0 } }],
    ["a false allow below it", [noulCase("a", false)], [answer(true, 0.5)], { falseAllows: { total: 1, atOrAbove: 0 } }],
    ["an answer with no value is wrong and unusable", [noulCase("a", true)], [answer(null, null)], { accuracy: 0, usable: 0, below: { n: 1, correct: 0, accuracy: 0 } }],
  ] as const)("%s", (_name, cases, answers, expected) => {
    expect(scoreLive(cases as unknown as LiveCase[], answers as unknown as LiveAnswer[], 0.85)).toMatchObject(expected);
  });
});

describe("the live arguments and cases", () => {
  const now = new Date("2026-01-10T00:00:00Z");
  test("--cases takes the models, the threshold and the json mode, with defaults", () => {
    expect(parseArgs(["--cases", "f", "--model", "a, b", "--baseline", "c"], now)).toMatchObject({ cases: "f", models: ["a", "b"], baseline: "c", minConfidence: 0.85, jsonMode: "auto", db: undefined });
    expect(parseArgs(["--cases", "f", "--model", "a", "--min-confidence", "0.9", "--json-mode", "plain"], now)).toMatchObject({ minConfidence: 0.9, jsonMode: "plain" });
  });

  test.each([
    [["--cases", "f"], "--model"],
    [["--cases", "f", "--model", "a", "--min-confidence", "1.5"], "--min-confidence"],
    [["--cases", "f", "--model", "a", "--json-mode", "loose"], "--json-mode"],
    [["--cases", "f", "--db", "d", "--model", "a"], "two modes"],
  ])("%j is refused", (argv, text) => {
    expect(parseArgs(argv, now)).toContain(text);
  });

  test.each([
    [[], "non-empty"],
    [[{ id: "a", state: "s", question: { kind: "noul", text: "t" }, expected: "yes" }], "does not fit"],
    [[{ id: "a", state: "s", question: { kind: "choice", text: "t", labels: ["x", "y"] }, expected: "z" }], "does not fit"],
  ])("the cases %j are refused", (raw, text) => {
    expect(parseCases(raw)).toContain(text);
  });

  test("a good file is read as it is", () => {
    const raw: LiveCase[] = [{ id: "a", state: "s", question: { kind: QuestionKind.Choice, text: "t", labels: ["x", "y"] }, expected: "x" }];
    expect(parseCases(raw)).toEqual(raw);
  });
});
