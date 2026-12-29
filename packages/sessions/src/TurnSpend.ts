import { AsyncLocalStorage } from "node:async_hooks";
import { EmbeddingPurpose, newId } from "@agent-harness/core";
import type { AiUsage } from "@agent-harness/core/Authoring";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import { billed, offeringPricesOf, recordUsage, sidePrice } from "./Usage";
import type { SessionEnv } from "./services/Support";

type Query = { readonly address: string; readonly purpose: EmbeddingPurpose; readonly usage: AiUsage; readonly at: Date };

const NOTHING: AiUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] };

/**
 * What the running turn spends outside its loop's own records: the search queries it embeds (recall, the memory and
 * session tools). A search has no turn id and often no write unit, so the queries are kept here and written by the
 * turn's own unit. A search made outside a turn is not collected: it is tenant spend.
 */
export class TurnSpend {
  private queries: Query[] = [];

  constructor(
    private readonly owner: { readonly tenant: string; readonly sessionId: string; readonly turnId: string },
  ) {}

  private static readonly running = new AsyncLocalStorage<{ readonly spend: TurnSpend; readonly purpose: EmbeddingPurpose }>();

  static current(): TurnSpend | null {
    return TurnSpend.running.getStore()?.spend ?? null;
  }

  /** Runs `work` as this turn; `purpose` says what its search queries are for. */
  within<T>(work: () => T, purpose: EmbeddingPurpose = EmbeddingPurpose.Query): T {
    return TurnSpend.running.run({ spend: this, purpose }, work);
  }

  /** The items of `source`, each step of it run as this turn. */
  async *iterate<T>(source: AsyncIterable<T>): AsyncGenerator<T, void, undefined> {
    const iterator = this.within(() => source[Symbol.asyncIterator]());
    let done = false;
    try {
      for (;;) {
        const next = await this.within(() => iterator.next());
        if (next.done === true) {
          done = true;
          return;
        }
        yield next.value;
      }
    } finally {
      if (!done) await this.within(() => iterator.return?.());
    }
  }

  query(address: string, usage: AiUsage | null | undefined, at: Date): void {
    const purpose = TurnSpend.running.getStore()?.purpose ?? EmbeddingPurpose.Query;
    this.queries.push({ address, purpose, usage: usage ?? NOTHING, at });
  }

  /** Writes and commits what was collected. It never throws: a turn does not fail over its accounting. */
  async write(env: SessionEnv): Promise<void> {
    const queries = this.queries;
    this.queries = [];
    if (queries.length === 0) return;
    try {
      const uow: ISessionUnitOfWork = env.uow;
      const prices = offeringPricesOf(env.client);
      for (const query of queries) {
        const offering = (await prices?.(query.address)) ?? null;
        await recordUsage(uow, {
          ...this.owner,
          messageId: `${query.purpose}:${newId()}`,
          purpose: query.purpose,
          step: 0,
          node: null,
          address: query.address,
          stopReason: null,
          usage: query.usage,
          at: query.at,
          offering,
          priced: sidePrice(query.usage, offering, query.at, billed(query.usage).length === 0),
        });
      }
      await uow.commit();
    } catch (error) {
      console.warn(`turn ${this.owner.turnId}: the cost of its search queries was not recorded`, error);
      await env.uow.rollback().catch(() => undefined);
    }
  }
}
