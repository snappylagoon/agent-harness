import type { AiContextMeasurement, AiUsage } from "@agent-harness/core/Authoring";
import { HarnessId, type AiCallError, isResolvedModel, apportion, type AiContextComponent, type AiPricing, UsageCategory, usageSourceOf } from "@agent-harness/core";
import type { AiResolvedModel } from "@agent-harness/core/Authoring";
import { priceUsage as priceCatalogueUsage } from "@agent-harness/core/Authoring";
import { decimalAdd, decimalShares } from "@agent-harness/agent";
import { TOKEN, TOKEN_KINDS, TURN_REST, newSessionMessageContext, newSessionMessageUsage, newSessionUsageItem } from "./records/Usage";
import type { SessionMessageUsage } from "./records/Usage";
import { newSessionPromptSnapshot, promptDigest, type SessionPromptSystemPart, type SessionPromptTool } from "./records/PromptSnapshot";
import { TURN_PURPOSE } from "@agent-harness/core/Authoring";
import { NO_SESSION } from "./NoSession";
import { sessionTurnStateTerminal } from "./records/Turn";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import type { SessionTurn } from "./records/Turn";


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

export type OfferingPricing = { readonly pricing: AiPricing; readonly discount: number | undefined };

export type OfferingPrices = (address: string) => Promise<OfferingPricing | null>;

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

export type CataloguePrice = { readonly cost: string | null; readonly parts: Readonly<Record<string, string>> };

function catalogueCost(offering: OfferingPricing, usage: AiUsage, at: Date): CataloguePrice {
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

const ITEM_PART: Readonly<Record<string, readonly string[]>> = {
  input_tokens: ["prompt"],
  output_tokens: ["completion"],
  cache_read_tokens: ["input_cache_read", "prompt"],
  cache_write_tokens: ["input_cache_write", "prompt"],
};

export const CATALOGUE_PRICE = "catalogue";

const ZERO = /^0(\.0+)?$/;

function isFree(offering: OfferingPricing): boolean {
  return Object.entries(offering.pricing).every(([key, value]) => key === "overrides" || key === "discount" || typeof value !== "string" || ZERO.test(value));
}

/**
 * The price of a call beside the turn's own. `unitBilled`: its tokens do not say what it cost (a reranker bills by
 * search unit; a provider reported no usage). Then the provider's cost is the price, and with no tokens and no cost
 * only a free offering is known to cost zero.
 */
export function sidePrice(usage: AiUsage, offering: OfferingPricing | null, at: Date, unitBilled: boolean): CataloguePrice {
  const listed: CataloguePrice = offering === null ? { cost: null, parts: {} } : catalogueCost(offering, usage, at);
  if (usage.cost && (unitBilled || listed.cost === null || listed.cost === "0")) {
    return { cost: numberText(usage.cost), parts: {} };
  }
  const tokens = TOKEN_KINDS.some((kind) => (usage[TOKEN_FIELDS[kind]] as number) > 0);
  if (unitBilled && !tokens && offering !== null && !isFree(offering)) {
    return { cost: null, parts: {} };
  }
  return listed;
}

export const REASONING_TOKENS = "reasoning_tokens";
export const PROVIDER_COST = "provider_cost";
const USD = "usd";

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

function numberText(value: number): string {
  const text = String(value);
  if (!/e/i.test(text)) {
    return text;
  }
  return value.toFixed(20).replace(/0+$/, "").replace(/\.$/, "");
}

export function billed(usage: AiUsage): Billed[] {
  const out: Billed[] = [];
  for (const kind of TOKEN_KINDS) {
    const used = usage[TOKEN_FIELDS[kind]] as number;
    if (used) {
      out.push({ kind, quantity: String(used), unit: TOKEN, detail: null, partIndex: null });
    }
  }
  if (usage.reasoningTokens) {
    out.push({ kind: REASONING_TOKENS, quantity: String(usage.reasoningTokens), unit: TOKEN, detail: null, partIndex: null });
  }
  if (usage.cost) {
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

export function priceUsage(options: {
  readonly usage: AiUsage;
  readonly at: Date;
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
  readonly offering?: OfferingPricing | null;
  readonly components?: readonly AiContextComponent[] | null;
  /** What was sent: stored as a shared snapshot when the context row is written. */
  readonly prompt?: { readonly systemParts: readonly SessionPromptSystemPart[]; readonly tools: readonly SessionPromptTool[] } | null;
  /** The latest request's prompt size and the window its harness reported, kept apart from the billed usage. */
  readonly context?: AiContextMeasurement | null;
  readonly harness?: string | null;
  /** A price already worked out: one share of a call that several turns pay. */
  readonly priced?: CataloguePrice;
};

export async function recordUsage(uow: ISessionUnitOfWork, input: RecordUsageInput): Promise<SessionMessageUsage | null> {
  const [provider, model] = splitAddress(input.address);
  const offering = input.offering ?? null;
  const { cost, parts } = input.priced ?? (offering === null ? { cost: null, parts: {} as Readonly<Record<string, string>> } : catalogueCost(offering, input.usage, input.at));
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
  // A row that is not the turn's own call can arrive after the turn closed: its total moves with it.
  if (usageSourceOf(input.purpose).category !== UsageCategory.Model && input.sessionId !== NO_SESSION) {
    await resettleEndedTurn(uow, input.turnId);
  }
  return header;
}

export type UsageShare = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly messageId: string;
  readonly purpose: string;
  /** A positive whole number: the size of what this share sent. */
  readonly weight: number;
};

/**
 * Records one billed call that several turns pay for. Tokens, units, the provider's cost and the catalogue price
 * are each apportioned by weight, so the rows add up exactly to what was billed.
 */
export async function recordSharedUsage(
  uow: ISessionUnitOfWork,
  call: Omit<RecordUsageInput, "sessionId" | "turnId" | "messageId" | "purpose" | "priced">,
  shares: readonly UsageShare[],
): Promise<void> {
  const weights = shares.map((share) => share.weight);
  const offering = call.offering ?? null;
  const whole = offering === null ? { cost: null, parts: {} as Readonly<Record<string, string>> } : catalogueCost(offering, call.usage, call.at);
  const tokens = TOKEN_KINDS.map((kind) => apportion(weights, call.usage[TOKEN_FIELDS[kind]] as number));
  const reasoning = apportion(weights, call.usage.reasoningTokens ?? 0);
  const providerCost = call.usage.cost ? decimalShares(numberText(call.usage.cost), weights) : null;
  const units = call.usage.units.map((unit) => decimalShares(numberText(unit.quantity), weights));
  const costs = whole.cost === null ? null : decimalShares(whole.cost, weights);
  const parts = Object.entries(whole.parts).map(([key, amount]) => [key, decimalShares(amount, weights)] as const);
  for (const [at, share] of shares.entries()) {
    const usage: AiUsage = {
      ...call.usage,
      ...Object.fromEntries(TOKEN_KINDS.map((kind, index) => [TOKEN_FIELDS[kind], tokens[index]?.[at] ?? 0])),
      ...(call.usage.reasoningTokens ? { reasoningTokens: reasoning[at] ?? 0 } : {}),
      ...(providerCost === null ? {} : { cost: Number(providerCost[at]) }),
      units: call.usage.units.map((unit, index) => ({ ...unit, quantity: Number(units[index]?.[at] ?? 0) })),
    };
    await recordUsage(uow, {
      ...call,
      sessionId: share.sessionId,
      turnId: share.turnId,
      messageId: share.messageId,
      purpose: share.purpose,
      usage,
      priced: { cost: costs?.[at] ?? null, parts: Object.fromEntries(parts.map(([key, amounts]) => [key, amounts[at] ?? "0"])) },
    });
  }
}

export type TurnCost = { readonly costUsd: string | null; readonly unpricedMessages: number };

/**
 * A turn's total: every priced row. It is unknown (null) only while one of the turn's own model calls has no
 * price; an unpriced background call is counted in `unpricedMessages` and does not blank the total.
 */
export function turnCostOf(rows: readonly SessionMessageUsage[]): TurnCost {
  const unpriced = rows.filter((row) => !row.priced);
  const own = unpriced.some((row) => usageSourceOf(row.purpose).category === UsageCategory.Model);
  return {
    costUsd: own ? null : rows.reduce((total, row) => (row.costUsd === null ? total : decimalAdd(total, row.costUsd)), "0"),
    unpricedMessages: unpriced.length,
  };
}

/** The turn's row is locked first, so a close and a late row cannot each miss what the other adds. */
async function resettleEndedTurn(uow: ISessionUnitOfWork, turnId: string): Promise<void> {
  const state = await uow.turns.lockForUsage(turnId);
  if (state === null || !sessionTurnStateTerminal(state)) {
    return;
  }
  await uow.turns.settleUsage(turnId, turnCostOf(await uow.usage.callsOfTurns([turnId])));
}

async function recordContext(uow: ISessionUnitOfWork, input: RecordUsageInput, header: SessionMessageUsage, parts: Readonly<Record<string, string>>): Promise<void> {
  const components = input.components ?? [];
  const estimated = components.reduce((total, part) => total + part.tokens, 0);
  const measured = input.context ?? null;
  // Codex thread deltas and ACP prompt results can bill multiple model calls.
  const aggregate = input.harness === HarnessId.Codex || input.harness === HarnessId.Antigravity || input.harness === HarnessId.Grok;
  const billed = input.usage.inputTokens + input.usage.cacheReadTokens + input.usage.cacheWriteTokens;
  const counted = measured?.inputTokens ?? (aggregate ? 0 : billed);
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
  const prompt = input.prompt ?? null;
  let digest: string | null = null;
  if (prompt !== null) {
    digest = promptDigest(prompt.systemParts, prompt.tools);
    await uow.usage.recordPromptSnapshot(
      newSessionPromptSnapshot({ tenant: header.tenant, digest, systemParts: prompt.systemParts.map((part) => ({ ...part })), tools: prompt.tools.map((tool) => ({ ...tool })) }),
    );
  }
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
      promptDigest: digest,
      windowTokens: measured?.windowTokens ?? null,
      route: measured?.route ?? null,
      harnessSessionId: measured?.harnessSessionId ?? null,
      at: header.at,
    }),
  );
}

export async function settleTurn(
  uow: ISessionUnitOfWork,
  turn: SessionTurn,
  options: { readonly spent: AiUsage | null; readonly at: Date; readonly offering?: OfferingPrices | null },
): Promise<void> {
  const spent = options.spent;
  await uow.turns.lockForUsage(turn.id);
  if (spent !== null) {
    await uow.usage.remove(turn.id, TURN_REST);
    // `spent` is the turn's own calls only, so only their rows are taken off it.
    const own = (await uow.usage.callsOfTurns([turn.id])).filter((row) => usageSourceOf(row.purpose).category === UsageCategory.Model);
    const accounted = {
      inputTokens: own.reduce((total, row) => total + row.inputTokens, 0),
      outputTokens: own.reduce((total, row) => total + row.outputTokens, 0),
      cacheReadTokens: own.reduce((total, row) => total + row.cacheReadTokens, 0),
      cacheWriteTokens: own.reduce((total, row) => total + row.cacheWriteTokens, 0),
    };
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
  const cost = turnCostOf(await uow.usage.callsOfTurns([turn.id]));
  turn.unpricedMessages = cost.unpricedMessages;
  turn.costUsd = cost.costUsd;
}
