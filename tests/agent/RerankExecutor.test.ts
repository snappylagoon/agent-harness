import { describe, expect, test } from "bun:test";

import type { RerankRequest, RerankResult } from "@agent-harness/openrouter";

import type { AiCallError } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAiCallError } from "@agent-harness/core/generation/index";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import type { ExecutorAnswer, ExecutorCall } from "@agent-harness/agent/operations/Executor";
import { bandsOf, rerankConfidence, rerankExecutor } from "@agent-harness/agent/operations/Rerank";

const { Rerank } = ENDPOINT_KINDS;
const CATALOGUE = OPERATIONS["catalogue.select"].id;
const RECALL = OPERATIONS["memory.recall"].id;

/** A reranker that scores the documents in order by `scores` (a missing score leaves the document out). */
function client(scores: readonly (number | undefined)[]) {
  const requests: RerankRequest[] = [];
  return {
    requests,
    async rerank(request: RerankRequest): Promise<RerankResult | AiCallError> {
      requests.push(request);
      return {
        model: request.model,
        provider: "p",
        results: scores.flatMap((score, index) => (score === undefined ? [] : [{ index, document: { text: String(request.documents[index]) }, relevance_score: score }])),
        usage: { total_tokens: 12 },
      };
    },
  };
}

function callOf(operation: OperationId, input: unknown, entry: Record<string, unknown> = {}): ExecutorCall<never> {
  return {
    operation,
    endpoint: Rerank,
    model: "rank:one",
    executor: { endpoint: Rerank, model: "rank:one", high: 0.8, low: 0.2, ...entry },
    prompt: { id: "op", text: undefined, guidance: undefined, version: "" },
    options: {},
    input,
    history: [],
    signal: new AbortController().signal,
  } as unknown as ExecutorCall<never>;
}

const catalogue = {
  incoming: "open the pull request",
  tools: [
    { server: "gh", name: "open_pr", description: "Open a pull request" },
    { server: "gh", name: "list_issues", description: "List issues" },
    { server: "fs", name: "read", description: "Read a file" },
  ],
  skills: [{ name: "review", description: "Review a change" }],
  loaded: [],
  recent: [],
};

type Selection = { skills: string[]; tools: { server: string; name: string }[]; uncertain: { skills: string[]; tools: { server: string; name: string }[] } };

describe("bandsOf", () => {
  const documents = ["a", "b", "c", "d", "e"].map((id) => ({ id, text: id }));
  const ranked = [
    { id: "a", index: 0, score: 0.95 },
    { id: "b", index: 1, score: 0.8 },
    { id: "c", index: 2, score: 0.5 },
    { id: "d", index: 3, score: 0.2 },
  ];
  test.each([
    { name: "picks at or above high, the band between, the rest dropped; an unscored one is uncertain", max: undefined, picked: ["a", "b"], uncertain: ["c", "e"], dropped: 1 },
    { name: "max_picks keeps the best", max: 1, picked: ["a"], uncertain: ["c", "e"], dropped: 1 },
  ])("$name", ({ max, picked, uncertain, dropped }) => {
    expect(bandsOf(documents, ranked, { high: 0.8, low: 0.2, max_picks: max })).toEqual({ picked: [...picked], uncertain: [...uncertain], dropped });
  });

  test.each([
    { total: 4, uncertain: 0, floor: 0.9, expected: 1 },
    { total: 4, uncertain: 1, floor: 0.9, expected: 0.75 },
    { total: 4, uncertain: 3, floor: 0.9, expected: 0.25 },
    { total: 4, uncertain: 1, floor: 0.5, expected: 0.5 - 1e-6 },
    { total: 4, uncertain: 1, floor: undefined, expected: 0.75 },
  ])("the confidence of $uncertain of $total uncertain under a floor of $floor is held under the floor", ({ total, uncertain, floor, expected }) => {
    const confidence = rerankConfidence(total, uncertain, floor);
    expect(confidence).toBeCloseTo(expected, 6);
    if (uncertain > 0) {
      expect(confidence).toBeLessThan(floor ?? 1);
    }
  });
});

describe("rerankExecutor: catalogue.select", () => {
  test("picks above high, the band is uncertain and handed over to the next executor as its candidates", async () => {
    const fake = client([0.95, 0.1, 0.5, 0.3]);
    const out = (await rerankExecutor({ client: fake, redact: null }).run(callOf(CATALOGUE, catalogue, { min_confidence: 0.9 }))) as ExecutorAnswer<Selection>;
    expect(fake.requests[0]?.documents).toEqual(["gh:open_pr: Open a pull request", "gh:list_issues: List issues", "fs:read: Read a file", "review: Review a change"]);
    expect(fake.requests[0]?.query).toBe("open the pull request");
    expect(out.value.tools).toEqual([{ server: "gh", name: "open_pr" }]);
    expect(out.value.skills).toEqual([]);
    expect(out.value.uncertain).toEqual({ skills: ["review"], tools: [{ server: "fs", name: "read" }] });
    // two of four are uncertain: below the floor, so the chain hands over
    expect(out.confidence).toBeLessThan(0.9);
    const handed = out.handover?.input as { tools: unknown[]; skills: unknown[] };
    expect(handed.tools).toHaveLength(1);
    expect(handed.skills).toHaveLength(1);
    // what the LLM leg picks of the band is added to the reranker's picks
    const merged = out.handover?.merge?.({ skills: ["review"], tools: [], reason: "x" } as never) as unknown as Selection;
    expect(merged.skills).toEqual(["review"]);
    expect(merged.tools).toEqual([{ server: "gh", name: "open_pr" }]);
  });

  test("nothing uncertain: full confidence and no handover", async () => {
    const out = (await rerankExecutor({ client: client([0.95, 0.1, 0.05, 0.1]), redact: null }).run(callOf(CATALOGUE, catalogue))) as ExecutorAnswer<Selection>;
    expect(out.confidence).toBe(1);
    expect(out.handover).toBeUndefined();
    expect(out.value.tools).toEqual([{ server: "gh", name: "open_pr" }]);
  });

  test("max_picks caps the picks of the turn", async () => {
    const out = (await rerankExecutor({ client: client([0.9, 0.95, 0.85, 0.99]), redact: null }).run(callOf(CATALOGUE, catalogue, { max_picks: 2 }))) as ExecutorAnswer<Selection>;
    expect(out.value.skills).toEqual(["review"]);
    expect(out.value.tools).toEqual([{ server: "gh", name: "list_issues" }]);
  });

  test("a tool that is already loaded is not ranked", async () => {
    const fake = client([0.9, 0.1, 0.1]);
    await rerankExecutor({ client: fake, redact: null }).run(callOf(CATALOGUE, { ...catalogue, loaded: ["gh:open_pr"] }));
    expect(fake.requests[0]?.documents).toHaveLength(3);
  });

  test("the features are the query, the candidates and the bands", async () => {
    const out = (await rerankExecutor({ client: client([0.9, 0.1, 0.1, 0.1]), redact: null }).run(callOf(CATALOGUE, catalogue))) as ExecutorAnswer<unknown>;
    expect(out.features).toMatchObject({ query: "open the pull request", picked: ["tool:gh:open_pr"], uncertain: [] });
  });
});

describe("rerankExecutor: memory.recall", () => {
  const recall = { incoming: "what tea do I like", candidates: [["f1", "fact", "likes green tea"], ["f2", "fact", "lives in Rome"], ["f3", "fact", "drinks tea at five"]] };

  test("facts above high are kept, in the order given; the band goes to the next executor", async () => {
    const out = (await rerankExecutor({ client: client([0.9, 0.05, 0.5]), redact: null }).run(callOf(RECALL, recall))) as ExecutorAnswer<{ ids: string[] }>;
    expect(out.value.ids).toEqual(["f1"]);
    expect(out.confidence).toBeLessThan(1);
    expect((out.handover?.input as { candidates: unknown[] }).candidates).toEqual([["f3", "fact", "drinks tea at five"]]);
    expect((out.handover?.merge?.({ ids: ["f3"] } as never) as unknown as { ids: string[] }).ids).toEqual(["f1", "f3"]);
  });
});

describe("rerankExecutor: errors", () => {
  test.each([
    { name: "another operation", operation: OPERATIONS["decisions.decide"].id, input: {}, code: AiErrorCode.InvalidRequest },
    { name: "nothing to rank", operation: CATALOGUE, input: { ...catalogue, tools: [], skills: [] }, code: AiErrorCode.InvalidRequest },
  ])("$name is a request error", async ({ operation, input, code }) => {
    const out = await rerankExecutor({ client: client([]), redact: null }).run(callOf(operation, input));
    expect(isAiCallError(out) && out.code).toBe(code);
  });

  test("a score for a document that is not there is invalid", async () => {
    const bad = { async rerank(): Promise<RerankResult> { return { model: "m", results: [{ index: 9, document: {}, relevance_score: 0.5 }] }; } };
    const out = await rerankExecutor({ client: bad, redact: null }).run(callOf(CATALOGUE, catalogue));
    expect(isAiCallError(out) && out.code).toBe(AiErrorCode.InvalidOutput);
  });
});
