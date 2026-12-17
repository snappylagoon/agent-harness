import { createHash } from "node:crypto";

import { AiErrorCode, PluginDataVectorState as S } from "@agent-harness/core";
import type { PluginRecord } from "@agent-harness/sessions";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";

import { PluginVectorPort, queueModelOf, sourceTextOf } from "./VectorPort";
import type { TextEmbedder } from "./VectorPort";

export const VECTOR_DRAIN_BATCH = 32;

export type VectorDrainOutcome = {
  /** Rows given a vector (or marked, their text unchanged). */
  readonly embedded: number;
  /** Rows the model gave nothing for: still queued. */
  readonly failed: number;
  /** The state after the pass. */
  readonly state: S | null;
  readonly ready: boolean;
};

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

const rowId = (r: PluginRecord): string => `${r.scopeKind}\u0000${r.scopeId}\u0000${r.id}`;

/**
 * The embed pass of one collection (not the session job queue). Three short steps: claim (read the queue, unit ends), embed (NO unit
 * is open while the model is called), write (one short unit: the vectors of the building-or-active generation and the marks).
 * A row whose source text is unchanged since its last embedding is only marked. A row the model failed on stays queued; its tries
 * are counted here and, past `maxAttempts`, it is skipped by this drain (never dropped) until `retry`.
 */
export class VectorDrain {
  private readonly attempts = new Map<string, number>();

  constructor(
    private readonly port: PluginVectorPort,
    private readonly deps: {
      readonly open: () => Promise<ISessionUnitOfWork>;
      readonly tenant: () => string;
      readonly plugin: string;
      readonly collection: string;
      readonly from: string;
      readonly embedder: () => TextEmbedder | null;
    },
  ) {}

  /** Forget the tries: the rows given up on are tried again. */
  retry(): void {
    this.attempts.clear();
  }

  async run(batchSize = VECTOR_DRAIN_BATCH): Promise<VectorDrainOutcome> {
    const key = { tenant: this.deps.tenant(), plugin: this.deps.plugin, collection: this.deps.collection };
    const embedder = this.deps.embedder();
    const status = await this.port.status();
    if (embedder === null || status === null || (status.state !== S.Backfilling && status.state !== S.Migrating && status.state !== S.Ready)) {
      return { embedded: 0, failed: 0, state: status?.state ?? null, ready: false };
    }
    // claim
    const queue = queueModelOf(status);
    const claimed = await this.read(async (uow) => await uow.pluginVectors.listUnembedded(key, { model: queue, limit: batchSize + this.attempts.size }));
    const rows = claimed.filter((c) => (this.attempts.get(rowId(c.record)) ?? 0) < embedder.maxAttempts).slice(0, batchSize);
    const work = rows.map((c) => {
      const text = sourceTextOf(c.record, this.deps.from);
      const hash = sha256(text ?? "");
      return { record: c.record, text, hash, same: c.embeddedHash === hash && c.record.embeddedModel === queue };
    });
    // embed: no unit is open
    const toEmbed = work.filter((w) => !w.same && w.text !== null && w.text !== "");
    let vectors: readonly (readonly number[] | null)[] = [];
    if (toEmbed.length > 0) {
      vectors = await embedder.embed(toEmbed.map((w) => w.text as string));
    }
    const vectorOf = new Map(toEmbed.map((w, i) => [rowId(w.record), vectors[i] ?? null]));
    // write
    let embedded = 0;
    let failed = 0;
    const problem: { text: string | null } = { text: null };
    await this.write(async (uow) => {
      const state = await uow.pluginVectors.getState(key);
      const generation = state === null ? null : (state.buildingGeneration ?? state.activeGeneration);
      if (state === null || generation === null) {
        return;
      }
      const marks: { id: string; hash: string }[] = [];
      for (const w of work) {
        const scope = { kind: w.record.scopeKind, id: w.record.scopeId };
        const current = await uow.pluginData.get({ ...key, scopeKind: scope.kind, scopeId: scope.id }, w.record.id);
        if (current === null || sha256(sourceTextOf(current, this.deps.from) ?? "") !== w.hash) {
          // changed or removed while the model was called: left for the next pass
          continue;
        }
        if (w.same || w.text === null || w.text === "") {
          marks.push({ id: w.record.id, hash: w.hash });
          embedded += 1;
          continue;
        }
        const vector = vectorOf.get(rowId(w.record)) ?? null;
        if (vector === null) {
          this.attempts.set(rowId(w.record), (this.attempts.get(rowId(w.record)) ?? 0) + 1);
          failed += 1;
          continue;
        }
        if (vector.length !== state.dimension) {
          problem.text = `the model ${state.model} gave ${vector.length} values for the declared dimension ${state.dimension} (${AiErrorCode.VectorDimensionMismatch})`;
          break;
        }
        await this.port.write(uow, state, generation, w.record.id, scope, vector);
        marks.push({ id: w.record.id, hash: w.hash });
        embedded += 1;
      }
      // marks are per scope: the key carries it
      for (const mark of marks) {
        const record = work.find((w) => w.record.id === mark.id)?.record as PluginRecord;
        await uow.pluginVectors.markEmbedded({ ...key, scopeKind: record.scopeKind, scopeId: record.scopeId }, [mark], queue, new Date());
      }
    });
    if (problem.text !== null) {
      const now = await this.port.status();
      await this.port.fail(now?.buildingGeneration ?? now?.activeGeneration ?? 1, problem.text);
      return { embedded, failed, state: S.Failed, ready: false };
    }
    if (rows.length === 0 && claimed.length > 0) {
      // every queued row is given up on: the build cannot finish by itself
      const now = await this.port.status();
      if (now?.buildingGeneration !== null && now !== null) {
        await this.port.fail(now.buildingGeneration, "the model failed on every queued row: retry to try again");
        return { embedded, failed, state: S.Failed, ready: false };
      }
    }
    const done = await this.port.finish();
    return { embedded, failed, state: (await this.port.status())?.state ?? null, ready: done === "ready" };
  }

  private async read<T>(work: (uow: ISessionUnitOfWork) => Promise<T>): Promise<T> {
    return await this.write(work);
  }

  private async write<T>(work: (uow: ISessionUnitOfWork) => Promise<T>): Promise<T> {
    const uow = await this.deps.open();
    try {
      const result = await work(uow);
      await uow.commit();
      return result;
    } catch (error) {
      await uow.rollback();
      throw error;
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  }
}
