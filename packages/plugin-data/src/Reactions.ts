import {
  AiErrorCode,
  PluginReactionDeliveryEventKind,
  PluginReactionDeliveryState,
  canReact,
  evaluateReactionFilter,
  nextDepth,
  reduceDelivery,
} from "@agent-harness/core";
import type { PluginReactionAction, PluginReactionDelivery } from "@agent-harness/core";
import { newPluginReactionDelivery } from "@agent-harness/sessions";
import type { PluginEventRecord, PluginReactionDeliveryRecord, PluginReactionRecord } from "@agent-harness/sessions";
import type { IPluginDataRepository, PluginWriteMeta } from "@agent-harness/sessions/repositories/PluginData";
import type { IPluginReactionRepository } from "@agent-harness/sessions/repositories/PluginReactions";
import { toChangeEvent } from "./PluginCollection";

/** What an action receives besides the reaction and the event. */
export type ReactionContext = {
  /** `reaction:event`: the same for every repeat of one delivery, so an action can drop a repeat (at-least-once). */
  readonly dedupeKey: string;
  /** The depth a write made by this action must carry (the event's depth plus 1). */
  readonly depth: number;
  /** The chain id a write made by this action must carry. */
  readonly correlationId: string;
};

export type ReactionActionResult = { readonly ok: true } | { readonly ok: false; readonly error: string; readonly retryAfterMs?: number };
export type ReactionActionFn = (reaction: PluginReactionRecord, event: PluginEventRecord, ctx: ReactionContext) => Promise<ReactionActionResult>;
/** The host supplies the real actions; the dispatcher never calls a plugin or an agent itself. */
export type ReactionActions = { readonly [K in PluginReactionAction["kind"]]: ReactionActionFn };

export type ReactionWake = { stop(): Promise<void> | void };

export type ReactionDispatcherOptions = {
  readonly tenant: string;
  readonly reactions: IPluginReactionRepository;
  readonly data: Pick<IPluginDataRepository, "events" | "eventHead">;
  readonly actions: ReactionActions;
  /** Starts the wake: calls `onWake` when a `plugin.**` bus event arrives (the host binds a bus consumer). Optional: the sweep alone works. */
  readonly subscribe?: (onWake: () => void) => Promise<ReactionWake> | ReactionWake;
  readonly now?: () => Date;
  readonly newId?: () => string;
  readonly log?: (line: string) => void;
  /** Milliseconds between sweeps (default 30000; 0 turns the timer off). */
  readonly sweepIntervalMs?: number;
  /** The most one sweep pass may take before it logs `STALE: reaction sweep` and moves on (default 20000). */
  readonly passTimeoutMs?: number;
  readonly pageSize?: number;
};

export const REACTION_SWEEP_INTERVAL_MS = 30_000;
const DEFAULT_PASS_TIMEOUT_MS = 20_000;
const DEFAULT_PAGE_SIZE = 100;

/** The meta of a write made by a reaction: depth plus 1 and the chain's correlation id (the loop guard). */
export function reactionWriteMeta(event: Pick<PluginEventRecord, "depth" | "correlationId" | "id">, reactionId: string, newId: () => string = () => crypto.randomUUID()): PluginWriteMeta & { readonly depth: number; readonly correlationId: string } {
  return { causedBy: { kind: "reaction", id: reactionId }, correlationId: event.correlationId ?? event.id ?? newId(), depth: nextDepth(event) };
}

const toDelivery = (record: PluginReactionDeliveryRecord): PluginReactionDelivery => ({
  state: record.state,
  attempts: record.attempts,
  next_attempt_at: record.nextAttemptAt === null ? null : record.nextAttemptAt.getTime(),
  last_error: record.lastError,
});

/**
 * Turns change events into deliveries and runs them. States of a delivery (`reduceDelivery`): pending, delivered, dead.
 * A pass reads the events after each enabled reaction's cursor, enqueues one delivery per matching event (unique on
 * reaction and event: the dedupe), moves the cursor, then runs the due deliveries. A crash between an action and the save
 * repeats the action: at-least-once, so an action drops a repeat by `dedupeKey`.
 */
export class ReactionDispatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private wake: ReactionWake | null = null;
  private running: Promise<void> | null = null;
  private again = false;

  constructor(private readonly options: ReactionDispatcherOptions) {}

  private now(): Date {
    return (this.options.now ?? (() => new Date()))();
  }

  private log(line: string): void {
    (this.options.log ?? (() => undefined))(line);
  }

  async start(): Promise<void> {
    if (this.timer !== null || this.wake !== null) return;
    const interval = this.options.sweepIntervalMs ?? REACTION_SWEEP_INTERVAL_MS;
    if (interval > 0) {
      this.timer = setInterval(() => void this.pass(), interval);
      (this.timer as { unref?: () => void }).unref?.();
    }
    if (this.options.subscribe !== undefined) this.wake = await this.options.subscribe(() => void this.pass());
  }

  async stop(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    const wake = this.wake;
    this.wake = null;
    await wake?.stop();
    await this.running;
  }

  /** One pass, never two at once: a wake during a pass asks for one more pass. Never throws. */
  pass(): Promise<void> {
    if (this.running !== null) {
      this.again = true;
      return this.running;
    }
    const run = async (): Promise<void> => {
      do {
        this.again = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<"stale">((resolve) => {
          timer = setTimeout(() => resolve("stale"), this.options.passTimeoutMs ?? DEFAULT_PASS_TIMEOUT_MS);
          (timer as { unref?: () => void }).unref?.();
        });
        const work = this.sweep().then(() => "done" as const, (error: unknown) => {
          this.log(`reaction sweep failed: ${error instanceof Error ? error.message : String(error)}`);
          return "done" as const;
        });
        if ((await Promise.race([work, limit])) === "stale") this.log("STALE: reaction sweep");
        clearTimeout(timer);
      } while (this.again);
    };
    this.running = run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Read the new events of every enabled reaction, then run the due deliveries. */
  async sweep(): Promise<void> {
    const reactions = await this.options.reactions.listReactions(this.options.tenant, { enabled: true });
    for (const reaction of reactions) await this.collect(reaction);
    await this.deliverDue();
  }

  private async collect(reaction: PluginReactionRecord): Promise<void> {
    const limit = this.options.pageSize ?? DEFAULT_PAGE_SIZE;
    const key = { tenant: reaction.tenant, plugin: reaction.plugin, collection: reaction.collection };
    let cursor = reaction.cursorSeq;
    for (;;) {
      let page: readonly PluginEventRecord[];
      try {
        page = await this.options.data.events(key, cursor, limit);
      } catch (error) {
        if ((error as { code?: string }).code !== AiErrorCode.CursorExpired) throw error;
        const head = await this.options.data.eventHead(key);
        this.log(`reaction ${reaction.id}: events up to seq ${head} were pruned before they were read; cursor moved to the head`);
        await this.options.reactions.putReaction({ ...reaction, cursorSeq: head });
        return;
      }
      for (const event of page) {
        if (this.matches(reaction, event)) {
          await this.options.reactions.enqueueDelivery(
            newPluginReactionDelivery({ reactionId: reaction.id, eventId: event.id, eventSeq: event.seq, nextAttemptAt: this.now() }),
          );
        }
        cursor = event.seq;
      }
      if (page.length > 0) await this.options.reactions.putReaction({ ...reaction, cursorSeq: cursor });
      if (page.length < limit) return;
    }
  }

  private matches(reaction: PluginReactionRecord, event: PluginEventRecord): boolean {
    if (!reaction.ops.includes(event.op)) return false;
    if (reaction.scopeKind !== null && reaction.scopeKind !== event.scopeKind) return false;
    if (reaction.scopeId !== null && reaction.scopeId !== event.scopeId) return false;
    if (!canReact(event)) {
      this.log(`reaction ${reaction.id}: event ${event.id} is at depth ${event.depth}; skipped (loop guard)`);
      return false;
    }
    return evaluateReactionFilter(reaction.filter, toChangeEvent(event));
  }

  private async deliverDue(): Promise<void> {
    const due = await this.options.reactions.dueDeliveries(this.now(), this.options.pageSize ?? DEFAULT_PAGE_SIZE);
    for (const record of due) await this.deliverOne(record);
  }

  private async deliverOne(record: PluginReactionDeliveryRecord): Promise<void> {
    const reaction = await this.options.reactions.getReaction(this.options.tenant, record.reactionId);
    if (reaction === null || !reaction.enabled) return;
    const event = await this.eventOf(reaction, record);
    const policy = { max_attempts: reaction.maxAttempts, backoff_seconds: reaction.backoffSeconds };
    let result: ReactionActionResult;
    if (event === null) {
      result = { ok: false, error: "the event is no longer stored" };
    } else {
      const meta = reactionWriteMeta(event, reaction.id, this.options.newId);
      try {
        result = await this.options.actions[reaction.action.kind as keyof ReactionActions](reaction, event, { dedupeKey: `${reaction.id}:${event.id}`, depth: meta.depth, correlationId: meta.correlationId });
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    const now = this.now().getTime();
    const next = reduceDelivery(
      toDelivery(record),
      result.ok ? { kind: PluginReactionDeliveryEventKind.AttemptSucceeded } : { kind: PluginReactionDeliveryEventKind.AttemptFailed, error: result.error, now },
      policy,
    );
    const retryAfter = !result.ok && result.retryAfterMs !== undefined && next.next_attempt_at !== null ? Math.max(next.next_attempt_at, now + result.retryAfterMs) : next.next_attempt_at;
    await this.options.reactions.saveDelivery({
      ...record,
      state: next.state,
      attempts: next.attempts,
      nextAttemptAt: retryAfter === null ? null : new Date(retryAfter),
      lastError: next.last_error,
    });
  }

  private async eventOf(reaction: PluginReactionRecord, record: PluginReactionDeliveryRecord): Promise<PluginEventRecord | null> {
    try {
      const page = await this.options.data.events({ tenant: reaction.tenant, plugin: reaction.plugin, collection: reaction.collection }, record.eventSeq - 1, 1);
      return page.find((event) => event.id === record.eventId) ?? null;
    } catch (error) {
      if ((error as { code?: string }).code === AiErrorCode.CursorExpired) return null;
      throw error;
    }
  }

  /** A user asks to retry a dead delivery: it goes back to pending with its attempts reset. Whether it changed. */
  async retry(reactionId: string, eventId: string): Promise<boolean> {
    const record = (await this.options.reactions.listDeliveries(reactionId, PluginReactionDeliveryState.Dead)).find((item: PluginReactionDeliveryRecord) => item.eventId === eventId);
    const reaction = await this.options.reactions.getReaction(this.options.tenant, reactionId);
    if (record === undefined || reaction === null) return false;
    const next = reduceDelivery(toDelivery(record), { kind: PluginReactionDeliveryEventKind.RetryRequested, now: this.now().getTime() }, { max_attempts: reaction.maxAttempts, backoff_seconds: reaction.backoffSeconds });
    await this.options.reactions.saveDelivery({ ...record, state: next.state, attempts: next.attempts, nextAttemptAt: next.next_attempt_at === null ? null : new Date(next.next_attempt_at) });
    return true;
  }

  /** The dead deliveries of a reaction. */
  listFailures(reactionId: string): Promise<readonly PluginReactionDeliveryRecord[]> {
    return this.options.reactions.listDeliveries(reactionId, PluginReactionDeliveryState.Dead);
  }
}
