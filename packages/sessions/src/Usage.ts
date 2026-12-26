import type { AiContextMeasurement, AiUsage } from "@agent-harness/core/generation/index";
import { HarnessId, type AiCallError, isResolvedModel, apportion, type AiContextComponent, type AiPricing } from "@agent-harness/core";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import { priceUsage as priceCatalogueUsage } from "@agent-harness/core/models/Pricing";
import { decimalAdd, decimalShares } from "@agent-harness/agent";
import { TOKEN, TOKEN_KINDS, TURN_REST, newSessionMessageContext, newSessionMessageUsage, newSessionUsageItem } from "./records/Usage";
import type { SessionMessageUsage } from "./records/Usage";
import { newSessionPromptSnapshot, promptDigest, type SessionPromptSystemPart, type SessionPromptTool } from "./records/PromptSnapshot";
import { TURN_PURPOSE } from "@agent-harness/core/operations/Run";
import { usageTotalsComplete } from "./repositories/Usage";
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

const ITEM_PART: Readonly<Record<string, readonly string[]>> = {
  input_tokens: ["prompt"],
  output_tokens: ["completion"],
  cache_read_tokens: ["input_cache_read", "prompt"],
  cache_write_tokens: ["input_cache_write", "prompt"],
};

export const CATALOGUE_PRICE = "catalogue";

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
};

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
