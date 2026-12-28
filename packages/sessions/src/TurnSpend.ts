import { AsyncLocalStorage } from "node:async_hooks";
import { EmbeddingPurpose, newId } from "@agent-harness/core";
import type { AiUsage } from "@agent-harness/core/Authoring";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import { billed, offeringPricesOf, recordUsage } from "./Usage";
import type { SessionEnv } from "./services/Support";

type Query = { readonly address: string; readonly usage: AiUsage; readonly at: Date };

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

  private static readonly running = new AsyncLocalStorage<TurnSpend>();

  static current(): TurnSpend | null {
    return TurnSpend.running.getStore() ?? null;
  }

  within<T>(work: () => T): T {
    return TurnSpend.running.run(this, work);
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
    if (usage !== null && usage !== undefined && billed(usage).length > 0) {
      this.queries.push({ address, usage, at });
    }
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
        await recordUsage(uow, {
          ...this.owner,
          messageId: `${EmbeddingPurpose.Query}:${newId()}`,
          purpose: EmbeddingPurpose.Query,
          step: 0,
          node: null,
          address: query.address,
          stopReason: null,
          usage: query.usage,
          at: query.at,
          offering: (await prices?.(query.address)) ?? null,
        });
      }
      await uow.commit();
    } catch (error) {
      console.warn(`turn ${this.owner.turnId}: the cost of its search queries was not recorded`, error);
      await env.uow.rollback().catch(() => undefined);
    }
  }
}
