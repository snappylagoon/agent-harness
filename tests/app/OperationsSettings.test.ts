import { describe, expect, test } from "bun:test";

import { OperationsSettingsSchema } from "@agent-harness/agent/records/Settings";
import { demoCatalogue } from "@agent-harness/app/demo/Operations";
import { findOperation, operationLabel, sharedEndpoints } from "@agent-harness/app/features/operations/Catalogue";
import type { OperationCatalogue } from "@agent-harness/app/features/operations/Catalogue";
import { decisionPresetChain as agentPresetChain } from "@agent-harness/agent/operations/DecisionPreset";
import { OperationField, addExecutor, applyDecisionPreset, aspectTakesDecision, decisionChoices, decisionPriceLabel, hiddenDecisionCount, moveExecutor, patchExecutor, patchExecutorRequest, readExecutors, readField, removeExecutor, setBudget, setDefaultModel, setEnabled, setOption, setPrompt, validateOperations } from "@agent-harness/app/features/operations/Settings";
import { SessionsView, viewFromAddress, viewQueryValue } from "@agent-harness/app/features/operations/View";
import { OPERATIONS } from "../../packages/core/src/operations/Names";


const catalogue = demoCatalogue() as unknown as OperationCatalogue;
const TITLE = { aspect: OPERATIONS["title.generate"].aspect };
const MEMORY_RESOLVE = { aspect: OPERATIONS["memory.resolve"].aspect, operation: OPERATIONS["memory.resolve"].operation };
type Value = Record<string, unknown>;

describe("editing one field", () => {
  test.each<[what: string, edit: () => Value, expected: Value]>([
    ["enabled of an aspect", () => setEnabled({}, TITLE, true), { title: { enabled: true } }],
    ["a prompt as guidance", () => setPrompt({}, TITLE, { guidance: "short" }), { title: { prompt: { guidance: "short" } } }],
    ["a prompt as the whole text", () => setPrompt({}, TITLE, { text: "Name it." }), { title: { prompt: "Name it." } }],
    ["a budget", () => setBudget({}, TITLE, 300), { title: { budget: { max_tokens: 300 } } }],
    ["an option of an operation's override", () => setOption({}, MEMORY_RESOLVE, "candidates", 3), { memory: { operations: { resolve: { options: { candidates: 3 } } } } }],
    ["the default model", () => setDefaultModel({}, "demo:fast"), { model: "demo:fast" }],
  ])("%s", (_what, edit, expected) => {
    expect(edit()).toEqual(expected);
  });

  test.each<[what: string, start: Value, edit: (value: Value) => Value, expected: Value]>([
    ["the only field of an aspect", { title: { enabled: true } }, (value) => setEnabled(value, TITLE, undefined), {}],
    ["the only override of an aspect", { memory: { operations: { resolve: { budget: { max_tokens: 9 } } } } }, (value) => setBudget(value, MEMORY_RESOLVE, undefined), {}],
    ["a prompt left empty", { title: { prompt: "x", enabled: false } }, (value) => setPrompt(value, TITLE, { text: "" }), { title: { enabled: false } }],
    ["the default model", { model: "demo:fast" }, (value) => setDefaultModel(value, undefined), {}],
  ])("clearing %s leaves nothing behind", (_what, start, edit, expected) => {
    expect(edit(start)).toEqual(expected);
  });

  test("an edit does not change the value it was given", () => {
    const start = { title: { enabled: true } };
    setEnabled(start, TITLE, false);
    expect(start).toEqual({ title: { enabled: true } });
    expect(readField(start, TITLE, OperationField.Enabled)).toBe(true);
  });
});

describe("the executor chain", () => {
  const chain = (): Value => addExecutor(addExecutor({}, TITLE, { endpoint: "chat", model: "demo:fast" }), TITLE, { endpoint: "chat", model: "demo:careful", min_confidence: 0.8 });

  test("add, patch, move and remove", () => {
    expect(readExecutors(chain(), TITLE).map((one) => one.model)).toEqual(["demo:fast", "demo:careful"]);
    expect(readExecutors(patchExecutor(chain(), TITLE, 0, { shadow: true, provider: { order: ["a"] } }), TITLE)[0]).toEqual({ endpoint: "chat", model: "demo:fast", shadow: true, provider: { order: ["a"] } });
    expect(readExecutors(patchExecutor(chain(), TITLE, 1, { min_confidence: undefined }), TITLE)[1]).toEqual({ endpoint: "chat", model: "demo:careful" });
    expect(readExecutors(moveExecutor(chain(), TITLE, 1, 0), TITLE).map((one) => one.model)).toEqual(["demo:careful", "demo:fast"]);
    expect(readExecutors(removeExecutor(chain(), TITLE, 0), TITLE).map((one) => one.model)).toEqual(["demo:careful"]);
  });

  test("removing the last executor clears the chain", () => {
    expect(removeExecutor(addExecutor({}, TITLE, { endpoint: "chat" }), TITLE, 0)).toEqual({});
  });
});

describe("validation", () => {
  test.each<[what: string, value: unknown, problem: RegExp | null]>([
    ["an empty value", {}, null],
    ["a full aspect", { memory: { enabled: true, executors: [{ endpoint: "chat", model: "demo:fast", min_confidence: 0.5, shadow: false }], budget: { max_tokens: 100 }, prompt: { guidance: "x" } } }, null],
    ["an unknown aspect", { nothing: {} }, /unknown aspect/],
    ["an unknown operation", { memory: { operations: { nothing: {} } } }, /unknown operation/],
    ["an unknown field", { title: { colour: 1 } }, /unknown setting/],
    ["a confidence above 1", { title: { executors: [{ endpoint: "chat", min_confidence: 2 }] } }, /between 0 and 1/],
    ["an endpoint the operation does not allow", { memory: { operations: { resolve: { executors: [{ endpoint: "rerank", model: "m" }] } } } }, /takes endpoints/],
    ["an empty chain", { title: { executors: [] } }, /at least one/],
    ["a budget of zero", { title: { budget: { max_tokens: 0 } } }, /at least 1/],
  ])("%s", (_what, value, problem) => {
    const problems = validateOperations(value, catalogue);
    if (problem === null) {
      expect(problems).toEqual([]);
    } else {
      expect(problems.join("\n")).toMatch(problem);
    }
  });

  test.each<[what: string, value: unknown]>([
    ["a full aspect", { memory: { enabled: true, executors: [{ endpoint: "chat", model: "demo:fast", min_confidence: 0.5 }], budget: { max_tokens: 100 } } }],
    ["an unknown aspect", { nothing: {} }],
    ["a confidence above 1", { title: { executors: [{ endpoint: "chat", min_confidence: 2 }] } }],
    ["an endpoint the operation does not allow", { memory: { operations: { resolve: { executors: [{ endpoint: "rerank", model: "m" }] } } } }],
    ["a budget of zero", { title: { budget: { max_tokens: 0 } } }],
  ])("the app and the host's schema agree on %s", (_what, value) => {
    expect(validateOperations(value, catalogue).length === 0).toBe(OperationsSettingsSchema.safeParse(value).success);
  });
});

describe("the catalogue helpers", () => {
  test("operations are found by id, and labels come from the id", () => {
    expect(findOperation(catalogue, OPERATIONS["memory.extract"].id)?.promptId).toBe(OPERATIONS["memory.extract"].promptId);
    expect(findOperation(catalogue, "nothing.here")).toBeUndefined();
    expect(operationLabel({ aspect: "memory", operation: "extract" })).toBe("Memory extract");
  });

  test("the endpoints an aspect shares are those every one of its operations allows", () => {
    const memory = catalogue.aspects.find((one) => one.id === OPERATIONS["memory.extract"].aspect)!;
    const every = memory.operations.map((one) => one.endpoints);
    expect(sharedEndpoints(memory).every((kind) => every.every((list) => list.includes(kind)))).toBe(true);
  });
});

describe("the view in the address", () => {
  test.each<[what: string, address: string | null, expected: SessionsView]>([
    ["no address", null, SessionsView.General],
    ["a plain tab", "#/settings?tab=types", SessionsView.General],
    ["the operations view", "#/settings?tab=types&view=operations", SessionsView.Operations],
    ["the memory view", "#/settings?tab=types&view=memory", SessionsView.Memory],
    ["the compaction view", "#/settings?tab=types&view=compaction", SessionsView.Compaction],
    ["a bare query", "tab=types&view=operations", SessionsView.Operations],
    ["a view nobody knows", "#/settings?tab=types&view=other", SessionsView.General],
  ])("%s", (_what, address, expected) => {
    expect(viewFromAddress(address)).toBe(expected);
  });

  test("the general view is the default and stays out of the address", () => {
    expect([viewQueryValue(SessionsView.General), viewQueryValue(SessionsView.Operations)]).toEqual([null, SessionsView.Operations]);
  });
});

describe("decision model picker", () => {
  const priced = (address: string, decision: string | undefined, prompt?: string, completion?: string) => ({ address, decision, pricing: prompt === undefined ? null : { prompt, completion } });

  test.each<[decision: string | undefined, listed: boolean]>([
    ["native", true],
    ["structured", true],
    ["plain", true],
    ["none", false],
    [undefined, false],
  ])("decision %s is listed: %s", (decision, listed) => {
    const choices = decisionChoices([priced("a:m", decision)]);
    expect(choices.map((one) => one.address)).toEqual(listed ? ["a:m"] : []);
    expect(hiddenDecisionCount([priced("a:m", decision)])).toBe(listed ? 0 : 1);
    if (listed) {
      expect(String(choices[0]!.badge)).toBe(String(decision));
    }
  });

  test("cheapest first, unpriced last, ties by address", () => {
    const order = decisionChoices([
      priced("z:unpriced", "plain"),
      priced("b:same", "native", "0.00000025", "0.00000125"),
      priced("a:same", "native", "0.00000025", "0.00000125"),
      priced("c:dear", "structured", "0.000003", "0.000015"),
      priced("d:cheap-out", "plain", "0.00000025", "0.000001"),
    ]).map((one) => one.address);
    expect(order).toEqual(["d:cheap-out", "a:same", "b:same", "c:dear", "z:unpriced"]);
  });

  test.each<[prompt: string | undefined, completion: string | undefined, label: string]>([
    ["0.00000025", "0.00000125", "$0.25 in / $1.25 out per 1M tokens"],
    ["0.00000025", undefined, "price unknown"],
    [undefined, undefined, "price unknown"],
  ])("price label %s %s", (prompt, completion, label) => {
    expect(decisionPriceLabel(decisionChoices([priced("a:m", "plain", prompt, completion)])[0]!)).toBe(label);
  });
});

describe("decision preset", () => {
  const scope = { aspect: "permission" };
  test("is valid and equals the agent's chain", () => {
    const value = applyDecisionPreset({}, scope, "x:y");
    expect(OperationsSettingsSchema.safeParse(value).success).toBe(true);
    expect(validateOperations(value, catalogue)).toEqual([]);
    expect(readExecutors(value, scope)).toEqual([...agentPresetChain(OPERATIONS["permission.check"].id, "x:y")]);
  });

  test("an aspect takes a decision when all its operations share the endpoint", () => {
    const permission = catalogue.aspects.find((one) => one.id === "permission")!;
    const title = catalogue.aspects.find((one) => one.id === "title")!;
    expect(aspectTakesDecision(permission)).toBe(true);
    expect(aspectTakesDecision(title)).toBe(false);
  });
});

describe("json_mode of a decision executor", () => {
  const scope = { aspect: "permission" };
  const withRequest = (request: unknown, model: string | null = "x:y") => ({ permission: { executors: [{ endpoint: "decision", ...(model === null ? {} : { model }), request }] } });

  test.each<[mode: string, ok: boolean]>([
    ["auto", true],
    ["structured", true],
    ["plain", true],
    ["bogus", false],
  ])("json_mode %s accepted by both: %s", (mode, ok) => {
    const value = withRequest({ json_mode: mode });
    expect(validateOperations(value, catalogue).length === 0).toBe(ok);
    expect(OperationsSettingsSchema.safeParse(value).success).toBe(ok);
  });

  test("a decision entry without a model is refused", () => {
    expect(validateOperations(withRequest({}, null), catalogue)).toHaveLength(1);
  });

  test("patchExecutorRequest sets and removes, leaving no empty request", () => {
    const start = applyDecisionPreset({}, scope, "x:y");
    const set = patchExecutorRequest(start, scope, 0, "json_mode", "plain");
    expect(readExecutors(set, scope)[0]!.request).toEqual({ json_mode: "plain" });
    const removed = patchExecutorRequest(set, scope, 0, "json_mode", undefined);
    expect("request" in readExecutors(removed, scope)[0]!).toBe(false);
  });
});
