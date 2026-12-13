import type { AiUsage } from "@agent-harness/core/generation/index";
import { type AiCallError, isResolvedModel, apportion, type AiContextComponent, type AiPricing } from "@agent-harness/core";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import { priceUsage as priceCatalogueUsage } from "@agent-harness/core/models/Pricing";
import { decimalAdd, decimalShares } from "@agent-harness/agent";
import { TOKEN, TOKEN_KINDS, TURN_REST, newSessionMessageContext, newSessionMessageUsage, newSessionUsageItem } from "./records/Usage";
import type { SessionMessageUsage } from "./records/Usage";
import { TURN_PURPOSE } from "@agent-harness/core/operations/Run";
import { usageTotalsComplete } from "./repositories/Usage";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import type { SessionTurn } from "./records/Turn";

/**
 * What a turn's generated messages used and cost: recorded as each one is generated, settled when the turn ends.
 *
 *     recordUsage(uow, ...)    a `model.generated` of the turn, or an attempt of an operation's run (`OperationRuns.ts`) -> its
 *                              `SessionMessageUsage` and items,
 *                              priced by the model's offering (`Journal.ts`)
 *     priceUsage(...)          what one call cost, by the same rule, writing nothing: what the loop's budget counts
 *                              (`SessionJournal.cost`, the agent's `IAiPricer`)
 *     settleTurn(uow, turn, ...)  the turn's cost and unpriced count from its messages; a spend the messages did not
 *                              account for (a harness that reports usage only at the end) as one `turn` row
 *
 * Where the price is. A call to a model whose RESOLVED OFFERING carries `pricing` (the catalogue's: its card's list price with the
 * offering's laid over it, and the offering's `discount`; core/models/Pricing.ts) is priced by that, by `priceUsage` of core, at the
 * time of the call: the cost is `null` when anything it used has no price (never a silent $0), else its exact decimal string of up to
 * 18 places. A model whose offering has no pricing, or an address that resolves to none, is unpriced: its message records
 * `costUsd: null` and `priced: false`, and so does its turn. There is no other price list.
 */

/** `provider:model` -> `[provider, model]`; a bare model has no provider. */
export function splitAddress(address: string | null | undefined): readonly [string | null, string] {
  if (address === null || address === undefined || address === "") {
    return [null, "unknown"];
  }
  const colon = address.indexOf(":");
  if (colon < 0) {
    return [null, address];
  }
  const model = address.slice(colon + 1);
  return model !== "" ? [address.slice(0, colon), model] : [null, address];
}

/** What the catalogue charges for the model a call went to: the resolved offering's pricing and discount. */
export type OfferingPricing = { readonly pricing: AiPricing; readonly discount: number | undefined };

/** The offering's pricing of an address, or null when it has none (or resolves to nothing): then the call is unpriced. */
export type OfferingPrices = (address: string) => Promise<OfferingPricing | null>;

/** The offering prices of a client's catalogue: the address resolved as a call resolves it. Null without a client. */
export function offeringPricesOf(client: { resolve(address: string): Promise<AiResolvedModel | AiCallError> } | null): OfferingPrices | null {
  if (client === null) {
    return null;
  }
  return async (address) => {
    const resolved = await client.resolve(address);
    if (!isResolvedModel(resolved) || resolved.pricing === undefined) {
      return null;
    }
    return { pricing: resolved.pricing, discount: resolved.discount };
  };
}

/**
 * What a call cost by the catalogue's pricing, and each price key's part of it: `cost` is null when anything it used has no
 * price. A call that billed `units` (images, seconds ...) cannot be priced by a token price list: unpriced.
 */
function catalogueCost(
  offering: OfferingPricing,
  usage: AiUsage,
  at: Date,
): { readonly cost: string | null; readonly parts: Readonly<Record<string, string>> } {
  if (usage.units.some((unit) => unit.quantity > 0)) {
    return { cost: null, parts: {} };
  }
  const priced = priceCatalogueUsage(
    offering.pricing,
    {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
    },
    { at, ...(offering.discount === undefined ? {} : { discount: offering.discount }) },
  );
  return { cost: priced.unpriced ? null : priced.usd, parts: priced.parts };
}

/** The price key a token kind bills at, for an item's share of the cost: where it falls back to `prompt`, it is merged there. */
const ITEM_PART: Readonly<Record<string, readonly string[]>> = {
  input_tokens: ["prompt"],
  output_tokens: ["completion"],
  cache_read_tokens: ["input_cache_read", "prompt"],
  cache_write_tokens: ["input_cache_write", "prompt"],
};

/** What `SessionUsageItem.priceId` says of an item the catalogue priced. */
export const CATALOGUE_PRICE = "catalogue";

/** Items that report without being billed by our price list: the thinking share of the output, and the provider's own charge. */
export const REASONING_TOKENS = "reasoning_tokens";
export const PROVIDER_COST = "provider_cost";
const USD = "usd";

/** One thing a call billed. `quantity` is a decimal string. */
export type Billed = {
  readonly kind: string;
  readonly quantity: string;
  readonly unit: string;
  readonly detail: string | null;
  readonly partIndex: number | null;
};

const TOKEN_FIELDS: Readonly<Record<(typeof TOKEN_KINDS)[number], keyof AiUsage>> = {
  input_tokens: "inputTokens",
  output_tokens: "outputTokens",
  cache_read_tokens: "cacheReadTokens",
  cache_write_tokens: "cacheWriteTokens",
};

/** A JS number as a plain decimal string (never an exponent). */
function numberText(value: number): string {
  const text = String(value);
  if (!/e/i.test(text)) {
    return text;
  }
  return value.toFixed(20).replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * What a call billed: its tokens, then its other units. A kind it did not use is not billed (no zero rows).
 */
export function billed(usage: AiUsage): Billed[] {
  const out: Billed[] = [];
  for (const kind of TOKEN_KINDS) {
    const used = usage[TOKEN_FIELDS[kind]] as number;
    if (used) {
      out.push({ kind, quantity: String(used), unit: TOKEN, detail: null, partIndex: null });
    }
  }
  if (usage.reasoningTokens) {
    // Part of the output tokens, shown apart: the provider split them out. It adds no cost of its own.
    out.push({ kind: REASONING_TOKENS, quantity: String(usage.reasoningTokens), unit: TOKEN, detail: null, partIndex: null });
  }
  if (usage.cost) {
    // What the provider charged (OpenRouter's `usage.cost`), kept beside our price list's figure, never in place of it.
    out.push({ kind: PROVIDER_COST, quantity: numberText(usage.cost), unit: USD, detail: null, partIndex: null });
  }
  for (const unit of usage.units) {
    if (unit.quantity) {
      out.push({
        kind: unit.kind,
        quantity: numberText(unit.quantity),
        unit: unit.unit,
        detail: unit.detail,
        partIndex: unit.partIndex,
      });
    }
  }
  return out;
}

/**
 * What a call cost by its offering's pricing; null when the offering has none (or there is no offering), never a silent $0.
 * Writes nothing: what the loop's budget counts (`SessionJournal.cost`, the agent's `IAiPricer`).
 */
export function priceUsage(options: {
  readonly usage: AiUsage;
  readonly at: Date;
  /** The offering's pricing, when the model has one. */
  readonly offering?: OfferingPricing | null;
}): string | null {
  if (options.offering === undefined || options.offering === null) {
    return null;
  }
  return catalogueCost(options.offering, options.usage, options.at).cost;
}

export type RecordUsageInput = {
  readonly tenant: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly purpose: string;
  readonly step: number;
  readonly node: string | null;
  readonly address: string | null;
  readonly stopReason: string | null;
  readonly usage: AiUsage;
  readonly at: Date;
  readonly latencyMs?: number | null;
  /** The offering's pricing, when the model has one: it prices the message. Without it the message is unpriced. */
  readonly offering?: OfferingPricing | null;
  /** What the request was made of (the engine's estimate): stored with the usage as the call's composition. */
  readonly components?: readonly AiContextComponent[] | null;
};

/**
 * A message's usage and its items; null when it was recorded before (an event delivered twice). Priced by the offering's
 * pricing: its cost is `priceUsage`'s (null while anything is unpriced). Each item keeps its quantity and, when its price
 * key is its own, its share of the cost; `priceId` says the catalogue priced it.
 */
export async function recordUsage(uow: ISessionUnitOfWork, input: RecordUsageInput): Promise<SessionMessageUsage | null> {
  const [provider, model] = splitAddress(input.address);
  const offering = input.offering ?? null;
  const { cost, parts } = offering === null ? { cost: null, parts: {} as Readonly<Record<string, string>> } : catalogueCost(offering, input.usage, input.at);
  const lines = billed(input.usage);
  const keyOf = (kind: string): string | undefined => (ITEM_PART[kind] ?? []).find((key) => parts[key] !== undefined);
  const shared = new Map<string, number>();
  for (const line of lines) {
    const key = keyOf(line.kind);
    if (key !== undefined) {
      shared.set(key, (shared.get(key) ?? 0) + 1);
    }
  }
  const items = lines.map((line, seq) => {
    const key = keyOf(line.kind);
    const own = key !== undefined && shared.get(key) === 1 ? parts[key] : undefined;
    return newSessionUsageItem({
      turnId: input.turnId,
      messageId: input.messageId,
      seq,
      kind: line.kind,
      quantity: line.quantity,
      unit: line.unit,
      detail: line.detail,
      partIndex: line.partIndex,
      priceId: line.kind === PROVIDER_COST ? "provider" : offering === null || line.kind === REASONING_TOKENS ? null : CATALOGUE_PRICE,
      costUsd: own ?? null,
    });
  });
  const header = newSessionMessageUsage({
    turnId: input.turnId,
    messageId: input.messageId,
    tenant: input.tenant,
    sessionId: input.sessionId,
    purpose: input.purpose,
    step: input.step,
    node: input.node,
    provider,
    model,
    stopReason: input.stopReason,
    inputTokens: input.usage.inputTokens,
    outputTokens: input.usage.outputTokens,
    cacheReadTokens: input.usage.cacheReadTokens,
    cacheWriteTokens: input.usage.cacheWriteTokens,
    latencyMs: input.latencyMs ?? null,
    costUsd: cost,
    priced: cost !== null,
    at: input.at,
  });
  if (!(await uow.usage.record(header, items))) {
    return null;
  }
  await recordContext(uow, input, header, parts);
  return header;
}

/**
 * The composition of a recorded call: the estimated components fitted to the tokens the provider counted (largest remainder, so
 * they add up to it exactly; the estimates stay beside them), and the call's input cost shared among them by those tokens, so the
 * parts' costs plus the output cost are the call's cost. Without a provider count the estimates are the numbers. Nothing is stored
 * for a call with no components or no request tokens.
 */
async function recordContext(uow: ISessionUnitOfWork, input: RecordUsageInput, header: SessionMessageUsage, parts: Readonly<Record<string, string>>): Promise<void> {
  const components = input.components ?? [];
  const estimated = components.reduce((total, part) => total + part.tokens, 0);
  const counted = input.usage.inputTokens + input.usage.cacheReadTokens + input.usage.cacheWriteTokens;
  if (components.length === 0 || estimated === 0) {
    return;
  }
  const reported = counted > 0;
  const tokens = reported ? apportion(components.map((part) => part.tokens), counted) : components.map((part) => part.tokens);
  let outputCost: string | null = null;
  let inputCost: string | null = null;
  if (header.costUsd !== null) {
    const out = parts["completion"] ?? "0";
    outputCost = decimalAdd(header.costUsd, `-${out}`).startsWith("-") ? "0" : out;
    inputCost = decimalAdd(header.costUsd, `-${outputCost}`);
  }
  const costs = inputCost === null ? components.map(() => null) : decimalShares(inputCost, tokens);
  await uow.usage.recordContext(
    newSessionMessageContext({
      turnId: header.turnId,
      messageId: header.messageId,
      tenant: header.tenant,
      sessionId: header.sessionId,
      purpose: header.purpose,
      step: header.step,
      model: header.model,
      reported,
      inputTokens: reported ? counted : estimated,
      estimatedTokens: estimated,
      outputTokens: header.outputTokens,
      inputCostUsd: inputCost,
      outputCostUsd: outputCost,
      components: components.map((part, index) => ({ kind: part.kind, name: part.name, tokens: tokens[index] ?? 0, estimatedTokens: part.tokens, costUsd: costs[index] ?? null })),
      at: header.at,
    }),
  );
}

/**
 * The turn's cost from its messages. `spent`, the run's own total, when the turn ran to an end: what its messages did not
 * account for is recorded once as a `turn` message (`TURN_REST`), at the turn's model, so the turn's tokens and its messages'
 * always agree.
 */
export async function settleTurn(
  uow: ISessionUnitOfWork,
  turn: SessionTurn,
  options: { readonly spent: AiUsage | null; readonly at: Date; readonly offering?: OfferingPrices | null },
): Promise<void> {
  const spent = options.spent;
  if (spent !== null) {
    await uow.usage.remove(turn.id, TURN_REST);
    const accounted = await uow.usage.totalsOfTurns([turn.id]);
    const rest: AiUsage = {
      inputTokens: Math.max(spent.inputTokens - accounted.inputTokens, 0),
      outputTokens: Math.max(spent.outputTokens - accounted.outputTokens, 0),
      cacheReadTokens: Math.max(spent.cacheReadTokens - accounted.cacheReadTokens, 0),
      cacheWriteTokens: Math.max(spent.cacheWriteTokens - accounted.cacheWriteTokens, 0),
      units: [],
    };
    if (billed(rest).length > 0) {
      await recordUsage(uow, {
        tenant: turn.tenant,
        sessionId: turn.sessionId,
        turnId: turn.id,
        messageId: TURN_REST,
        purpose: TURN_PURPOSE,
        step: turn.stepsCount,
        node: null,
        address: turn.model,
        stopReason: null,
        usage: rest,
        at: options.at,
        offering: options.offering === undefined || options.offering === null || turn.model === null ? null : await options.offering(turn.model),
      });
    }
  }
  const totals = await uow.usage.totalsOfTurns([turn.id]);
  turn.unpricedMessages = totals.unpricedMessages;
  turn.costUsd = usageTotalsComplete(totals) ? totals.costUsd : null;
}
