import { describe, expect, test } from "bun:test";

import { decimalAdd } from "@agent-harness/agent/records/Money";
import { InMemoryCatalogue, resolveAddress } from "@agent-harness/core/models/Catalogue";
import { parseModelFiles } from "@agent-harness/core/models/File";
import { sumUsd } from "@agent-harness/core/models/Pricing";
import { newSessionTurn } from "@agent-harness/sessions/records/index";
import type { SessionMessageUsage, SessionUsageItem } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/index";
import { usageTotals } from "@agent-harness/sessions/repositories/Usage";
import { offeringPricesOf, priceUsage, recordUsage, settleTurn } from "@agent-harness/sessions/Usage";
import type { OfferingPrices } from "@agent-harness/sessions/Usage";

// A call is priced by the RESOLVED OFFERING's pricing (the files' `pricing`, `discount`), through core's `priceUsage`.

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
        pricing:
          prompt: "0.000003"
          completion: "0.000015"
          input_cache_read: "0.0000003"
          input_cache_write: "0.00000375"
          overrides: [{ min_prompt_tokens: 200000, prompt: "0.000006", completion: "0.0000225", input_cache_read: "0.0000006" }]
`;

const PROVIDERS = `providers:
  - id: bedrock-eu
    protocol: bedrock_converse
    connection: { region: eu-west-1 }
    models:
      - { id: priced, lab_model: acme/wiz }
      - { id: half, lab_model: acme/wiz, discount: 0.5 }
      - { id: cheaper, lab_model: acme/wiz, pricing: { prompt: "0.000001" } }
      - id: bare
        context_length: 1000
        max_completion_tokens: 100
        overrides: { input: { modalities: [text] }, output: { modalities: [text] } }
`;

const files = parseModelFiles({ text: LABS, source: "labs.yaml" }, { text: PROVIDERS, source: "providers.yaml" });
const catalogue = new InMemoryCatalogue({
  providers: files.providers,
  providerModels: files.providerModels,
  labs: files.labs,
  labModels: files.labModels,
});
const prices = offeringPricesOf({ resolve: (address) => resolveAddress(catalogue, address) });
if (prices === null) {
  throw new Error("no offering prices");
}
const offering: OfferingPrices = prices;

/** The part of a unit of work the usage ledger touches, in memory. */
class FakeUnit {
  readonly headers: SessionMessageUsage[] = [];
  readonly items: SessionUsageItem[] = [];
  readonly usage = {
    record: async (header: SessionMessageUsage, items: readonly SessionUsageItem[]): Promise<boolean> => {
      this.headers.push(header);
      this.items.push(...items);
      return true;
    },
    remove: async (): Promise<void> => undefined,
    totalsOfTurns: async () =>
      usageTotals({
        messages: this.headers.length,
        inputTokens: this.headers.reduce((sum, row) => sum + row.inputTokens, 0),
        outputTokens: this.headers.reduce((sum, row) => sum + row.outputTokens, 0),
        cacheReadTokens: this.headers.reduce((sum, row) => sum + row.cacheReadTokens, 0),
        cacheWriteTokens: this.headers.reduce((sum, row) => sum + row.cacheWriteTokens, 0),
        costUsd: this.headers.reduce((sum, row) => (row.costUsd === null ? sum : decimalAdd(sum, row.costUsd)), "0"),
        unpricedMessages: this.headers.filter((row) => !row.priced).length,
      }),
  };
}

const at = new Date("2026-12-01T12:00:00Z");
const usage = (parts: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number; cost?: number }) => ({
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  units: [],
  ...parts,
});

async function cost(address: string, parts: Parameters<typeof usage>[0]): Promise<string | null> {
  return priceUsage({ usage: usage(parts), at, offering: await offering(address) });
}

describe("a priced offering gives the call its exact cost", () => {
  test("input and output tokens at the card's list price", async () => {
    // 1000 x 0.000003 + 100 x 0.000015
    expect(await cost("bedrock-eu:priced", { inputTokens: 1000, outputTokens: 100 })).toBe("0.0045");
  });

  test("cache reads and writes at their own prices", async () => {
    // 1000 x 0.000003 + 100 x 0.000015 + 5000 x 0.0000003 + 2000 x 0.00000375
    expect(await cost("bedrock-eu:priced", { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 5000, cacheWriteTokens: 2000 })).toBe("0.0135");
  });

  test("a prompt above the override threshold bills at the override's prices, per key; the keys it leaves out keep the base", async () => {
    // total prompt 150000 + 100000 = 250000 > 200000: prompt 0.000006, completion 0.0000225, cache read 0.0000006
    // 150000 x 0.000006 + 1000 x 0.0000225 + 100000 x 0.0000006
    expect(await cost("bedrock-eu:priced", { inputTokens: 150000, outputTokens: 1000, cacheReadTokens: 100000 })).toBe("0.9825");
    // exactly at the threshold does not apply it (strictly greater)
    expect(await cost("bedrock-eu:priced", { inputTokens: 200000, outputTokens: 0 })).toBe("0.6");
  });

  test("the offering's discount multiplies the whole", async () => {
    expect(await cost("bedrock-eu:half", { inputTokens: 1000, outputTokens: 100 })).toBe("0.00225");
  });

  test("the offering's own price replaces the card's key by key", async () => {
    // prompt 0.000001 (the offering's), completion 0.000015 (the card's)
    expect(await cost("bedrock-eu:cheaper", { inputTokens: 1000, outputTokens: 100 })).toBe("0.0025");
  });

  test("a very small cost keeps its eighteen places, exactly", async () => {
    expect(await cost("bedrock-eu:priced", { inputTokens: 1, outputTokens: 0 })).toBe("0.000003");
  });
});

describe("an unpriced model stays unpriced", () => {
  test("an offering with no pricing has no offering price: the cost is null, never $0", async () => {
    expect(await offering("bedrock-eu:bare")).toBeNull();
    expect(priceUsage({ usage: usage({ inputTokens: 10, outputTokens: 10 }), at, offering: null })).toBeNull();
  });

  test("an address that resolves to nothing is unpriced by the catalogue", async () => {
    expect(await offering("bedrock-eu:no-such-model")).toBeNull();
  });

});

describe("what is recorded, and the turn's total", () => {
  const record = async (unit: FakeUnit, address: string, messageId: string, parts: Parameters<typeof usage>[0]) =>
    recordUsage(unit as unknown as ISessionUnitOfWork, {
      tenant: "t",
      sessionId: "s",
      turnId: "turn",
      messageId,
      purpose: "turn",
      step: 1,
      node: null,
      address,
      stopReason: null,
      usage: usage(parts),
      at,
      offering: await offering(address),
    });

  test("a message priced by the catalogue records its cost, its items and their shares", async () => {
    const unit = new FakeUnit();
    const header = await record(unit, "bedrock-eu:priced", "m1", { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 5000 });
    expect(header).toMatchObject({ costUsd: "0.006", priced: true, provider: "bedrock-eu", model: "priced" });
    expect(unit.items.map((item) => [item.kind, item.costUsd, item.priceId])).toEqual([
      ["input_tokens", "0.003", "catalogue"],
      ["output_tokens", "0.0015", "catalogue"],
      ["cache_read_tokens", "0.0015", "catalogue"],
    ]);
  });

  test("reasoning tokens and the provider's own charge are items beside the price list's cost, and change none of it", async () => {
    const unit = new FakeUnit();
    const call = { inputTokens: 1000, outputTokens: 100 };
    const plain = await record(unit, "bedrock-eu:priced", "m1", call);
    const extra = await record(unit, "bedrock-eu:priced", "m2", { ...call, reasoningTokens: 40, cost: 0.5 });
    expect(extra?.costUsd).toBe(plain?.costUsd ?? "");
    expect(unit.items.filter((item) => item.messageId === "m2").map((item) => [item.kind, item.quantity, item.unit, item.costUsd, item.priceId])).toEqual([
      ["input_tokens", "1000", "token", "0.003", "catalogue"],
      ["output_tokens", "100", "token", "0.0015", "catalogue"],
      ["reasoning_tokens", "40", "token", null, null],
      ["provider_cost", "0.5", "usd", null, "provider"],
    ]);
  });

  test("the turn's cost is the exact sum of its messages, and is null while any message is unpriced", async () => {
    const unit = new FakeUnit();
    const turn = newSessionTurn({ sessionId: "s", originTimelineId: "t", depth: 0 });
    turn.model = "bedrock-eu:priced";
    await record(unit, "bedrock-eu:priced", "m1", { inputTokens: 1000, outputTokens: 100 });
    await record(unit, "bedrock-eu:half", "m2", { inputTokens: 1000, outputTokens: 100 });
    await settleTurn(unit as unknown as ISessionUnitOfWork, turn, { spent: null, at, offering });
    expect(turn.unpricedMessages).toBe(0);
    expect(turn.costUsd).toBe("0.00675");
    // the same sum by core's exact adder
    expect(sumUsd(["0.0045", "0.00225"])).toBe("0.00675");

    await record(unit, "bedrock-eu:bare", "m3", { inputTokens: 10, outputTokens: 10 });
    await settleTurn(unit as unknown as ISessionUnitOfWork, turn, { spent: null, at, offering });
    expect(turn.unpricedMessages).toBe(1);
    expect(turn.costUsd).toBeNull();
  });

  test("the record layer's adder and core's agree on costs of eight and of eighteen places", () => {
    const values = ["0.00675", "0.12345678", "0.000000000000000003", "12"];
    expect(values.reduce((total, value) => decimalAdd(total, value), "0")).toBe(sumUsd(values));
  });
});
