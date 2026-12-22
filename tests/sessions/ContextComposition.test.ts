import { describe, expect, test } from "bun:test";

import { decimalAdd, decimalShares } from "@agent-harness/agent/records/Money";
import { ContextKind, apportion } from "@agent-harness/core";
import type { AiContextComponent } from "@agent-harness/core";
import { InMemoryCatalogue, resolveAddress } from "@agent-harness/core/models/Catalogue";
import { parseModelFiles } from "@agent-harness/core/models/File";
import type { SessionMessageContext, SessionPromptSnapshot, SessionMessageUsage, SessionUsageItem } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/index";
import { offeringPricesOf, recordUsage, type RecordUsageInput } from "@agent-harness/sessions/Usage";


const LABS = `labs:
  - id: acme
    name: Acme
    models:
      - id: wiz
        name: Wiz
        context_length: 1000000
        architecture: { input_modalities: [text], output_modalities: [text] }
        top_provider: { max_completion_tokens: 8000 }
        supported_parameters: [max_tokens]
        pricing: { prompt: "0.000003", completion: "0.000015" }
`;
const PROVIDERS = `providers:
  - id: bedrock-eu
    protocol: bedrock_converse
    connection: { region: eu-west-1 }
    models:
      - { id: priced, lab_model: acme/wiz }
      - id: bare
        context_length: 1000
        max_completion_tokens: 100
        overrides: { input: { modalities: [text] }, output: { modalities: [text] } }
`;
const files = parseModelFiles({ text: LABS, source: "labs.yaml" }, { text: PROVIDERS, source: "providers.yaml" });
const catalogue = new InMemoryCatalogue({ providers: files.providers, providerModels: files.providerModels, labs: files.labs, labModels: files.labModels });
const offering = offeringPricesOf({ resolve: (address) => resolveAddress(catalogue, address) })!;

class FakeUnit {
  readonly headers: SessionMessageUsage[] = [];
  readonly contexts: SessionMessageContext[] = [];
  readonly snapshots = new Map<string, SessionPromptSnapshot>();
  readonly usage = {
    record: async (header: SessionMessageUsage, _items: readonly SessionUsageItem[]): Promise<boolean> => {
      this.headers.push(header);
      return true;
    },
    recordPromptSnapshot: async (snapshot: SessionPromptSnapshot): Promise<void> => {
      if (!this.snapshots.has(snapshot.digest)) {
        this.snapshots.set(snapshot.digest, snapshot);
      }
    },
    recordContext: async (context: SessionMessageContext): Promise<void> => void this.contexts.push(context),
  };
}

const components: AiContextComponent[] = [
  { kind: ContextKind.System, name: null, tokens: 50 },
  { kind: ContextKind.Skill, name: "style", tokens: 30 },
  { kind: ContextKind.ToolDefinition, name: "note", tokens: 120 },
  { kind: ContextKind.User, name: null, tokens: 7 },
  { kind: ContextKind.ToolResult, name: "note", tokens: 13 },
];
const at = new Date("2026-12-01T12:00:00Z");

type Prompt = NonNullable<RecordUsageInput["prompt"]>;

async function record(
  address: string,
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number },
  parts: readonly AiContextComponent[] | null = components,
  options: { unit?: FakeUnit; messageId?: string; prompt?: Prompt | null } = {},
) {
  const unit = options.unit ?? new FakeUnit();
  await recordUsage(unit as unknown as ISessionUnitOfWork, {
    tenant: "t",
    sessionId: "s",
    turnId: "turn",
    messageId: options.messageId ?? "m1",
    purpose: "turn",
    step: 1,
    node: "generate",
    address,
    stopReason: "end_turn",
    usage: { cacheReadTokens: 0, cacheWriteTokens: 0, units: [], ...usage },
    at,
    offering: await offering(address),
    components: parts,
    prompt: options.prompt ?? null,
  });
  return unit;
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

describe("the composition stored with a call", () => {
  test.each([
    { name: "the provider's count scales the estimates and the parts add up to it", usage: { inputTokens: 1000, outputTokens: 100 }, reported: true, total: 1000 },
    { name: "cache tokens count as input", usage: { inputTokens: 600, outputTokens: 10, cacheReadTokens: 400 }, reported: true, total: 1000 },
    { name: "with no provider count the estimates are the numbers", usage: { inputTokens: 0, outputTokens: 10 }, reported: false, total: 220 },
  ])("$name", async ({ usage, reported, total }) => {
    const row = (await record("bedrock-eu:priced", usage)).contexts[0]!;
    expect(row.reported).toBe(reported);
    expect(row.inputTokens).toBe(total);
    expect(sum(row.components.map((part) => part.tokens))).toBe(total);
    expect(row.estimatedTokens).toBe(220);
    expect(row.components.map((part) => part.estimatedTokens)).toEqual([50, 30, 120, 7, 13]);
  });

  test("the parts' costs plus the output cost are the call's cost, to the last digit", async () => {
    const unit = await record("bedrock-eu:priced", { inputTokens: 1001, outputTokens: 77 });
    const row = unit.contexts[0]!;
    const total = row.components.reduce((cost, part) => decimalAdd(cost, part.costUsd!), row.outputCostUsd!);
    expect(total).toBe(unit.headers[0]!.costUsd!);
    expect(row.inputCostUsd).toBe("0.003003");
    expect(row.outputCostUsd).toBe("0.001155");
  });

  test("a model with no price has no costs, never $0", async () => {
    const row = (await record("bedrock-eu:bare", { inputTokens: 100, outputTokens: 5 })).contexts[0]!;
    expect([row.inputCostUsd, row.outputCostUsd, ...row.components.map((part) => part.costUsd)].every((cost) => cost === null)).toBe(true);
  });

  test("a call with no components records none", async () => {
    expect((await record("bedrock-eu:priced", { inputTokens: 10, outputTokens: 1 }, null)).contexts).toEqual([]);
  });
});

const tool = { name: "note", description: "Take a note", parameters: { type: "object" } };
const prompt: Prompt = {
  systemParts: [
    { kind: ContextKind.System, name: "base", text: "You are helpful.\n  Keep spaces." },
    { kind: ContextKind.Skill, name: "style", text: "Be brief." },
  ],
  tools: [tool],
};
const usage = { inputTokens: 100, outputTokens: 5 };

describe("the prompt snapshot stored with a call", () => {
  test("three steps with the same prompt share one snapshot and one digest", async () => {
    const unit = new FakeUnit();
    for (const messageId of ["a", "b", "c"]) {
      await record("bedrock-eu:priced", usage, components, { unit, messageId, prompt });
    }
    expect(unit.snapshots.size).toBe(1);
    expect(unit.contexts.map((row) => row.promptDigest)).toEqual(Array(3).fill([...unit.snapshots.keys()][0]));
  });

  test("a changed tool list stores a second snapshot with another digest", async () => {
    const unit = new FakeUnit();
    await record("bedrock-eu:priced", usage, components, { unit, messageId: "a", prompt });
    await record("bedrock-eu:priced", usage, components, { unit, messageId: "b", prompt: { ...prompt, tools: [tool, { name: "more", description: null, parameters: {} }] } });
    expect(unit.snapshots.size).toBe(2);
    expect(unit.contexts[0]!.promptDigest).not.toBe(unit.contexts[1]!.promptDigest);
  });

  test("without a prompt the digest is null and no snapshot is written", async () => {
    const unit = await record("bedrock-eu:priced", usage);
    expect(unit.contexts[0]!.promptDigest).toBeNull();
    expect(unit.snapshots.size).toBe(0);
  });

  test("the snapshot keeps the order, kind, name and text as sent", async () => {
    const unit = await record("bedrock-eu:priced", usage, components, { prompt });
    expect([...unit.snapshots.values()][0]!.systemParts).toEqual([...prompt.systemParts]);
  });
});

describe("the helpers", () => {
  test.each([
    { weights: [1, 1, 1], total: 10, expected: [4, 3, 3] },
    { weights: [50, 30, 120], total: 1000, expected: [250, 150, 600] },
    { weights: [0, 0], total: 5, expected: [0, 0] },
  ])("apportion $weights to $total", ({ weights, total, expected }) => {
    expect(apportion([...weights], total)).toEqual([...expected]);
  });

  test("decimalShares splits a cost and gives the rest to the largest", () => {
    const parts = decimalShares("0.000001", [1, 1, 1]);
    expect(parts.reduce((total, part) => decimalAdd(total, part), "0")).toBe("0.000001");
  });
});
