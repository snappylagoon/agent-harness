import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { AiContentKind, AiErrorCode, isAiCallError } from "@agent-harness/core";
import type { AiClient } from "@agent-harness/core";
import { AiOutputModality } from "@agent-harness/core/BrowserInput";
import { EventType } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import type { IKernel, IPluginRowInput } from "@agent-harness/kernel";
import { EMBEDDING_MAX_DIMENSIONS, EMBEDDING_NONE, EmbeddingChangeState, EmbeddingSetStatus } from "@agent-harness/protocol/EmbeddingChange";
import type { EmbeddingChangedData } from "@agent-harness/protocol/EmbeddingChange";
import type { EmbeddingService } from "@agent-harness/plugin-seams/Embedding";
import { SessionRefused, requeueEmbeddings } from "@agent-harness/sessions/services";
import type { MemoryEmbedding, SessionEnv } from "@agent-harness/sessions/services";
import { VectorOwnerKind } from "@agent-harness/sessions";

import { publishHostEvent } from "./Changes";
import { EmbeddingChangeEventKind as E, IDLE_EMBEDDING_CHANGE, embeddingChangeBusy, stepEmbeddingChange } from "./EmbeddingChange";
import type { EmbeddingChange, EmbeddingChangeEvent } from "./EmbeddingChange";
import type { ModelOffering } from "./Models";

/** What a person chose with `embedding.set`: kept on the host, over the plugins file. */
export type EmbeddingChoice = { readonly model: string; readonly dimensions: number | null };

const PROBE_TEXT = "dimension probe";
const SEAM_ROW = "embedding";
const HOST_SEAM_ROW = "host-embedding";
const NOTES_ROW = "notes-data";

/** The choice file sits beside the plugin overrides (the host's data folder). Without one the choice lives in memory only. */
export const embeddingChoicePath = (overridesPath: string | undefined): string | undefined =>
  overridesPath === undefined || overridesPath === "" ? undefined : join(dirname(overridesPath), "embedding-choice.json");

export function readEmbeddingChoice(path: string | undefined): EmbeddingChoice | null {
  if (path === undefined || !existsSync(path)) {
    return null;
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { model?: unknown; dimensions?: unknown };
    if (typeof parsed.model !== "string" || parsed.model === "") {
      return null;
    }
    const dimensions = typeof parsed.dimensions === "number" && Number.isInteger(parsed.dimensions) && parsed.dimensions > 0 ? parsed.dimensions : null;
    return parsed.model === EMBEDDING_NONE ? { model: EMBEDDING_NONE, dimensions: null } : dimensions === null ? null : { model: parsed.model, dimensions };
  } catch {
    return null;
  }
}

/** The `embedding` seam options with a person's choice laid over them. */
export const embeddingOptionsWith = (options: Record<string, unknown> | undefined, choice: EmbeddingChoice | null): Record<string, unknown> => {
  if (choice === null) {
    return { ...options };
  }
  const { dimensions: _dropped, ...rest } = options ?? {};
  return choice.model === EMBEDDING_NONE ? { ...rest, model: EMBEDDING_NONE, chosen: true } : { ...rest, model: choice.model, dimensions: choice.dimensions, chosen: true };
};

/** The plugins rows with the choice laid over the seam row and over `notes-data` (which follows the host-wide model). */
export function rowsWithEmbeddingChoice(rows: readonly IPluginRowInput[], choice: EmbeddingChoice | null): readonly IPluginRowInput[] {
  if (choice === null) {
    return rows;
  }
  return rows.map((row) => {
    const options = row.options as Record<string, unknown> | undefined;
    if (row.id === SEAM_ROW) {
      return { ...row, options: embeddingOptionsWith(options, choice) };
    }
    return row.id === NOTES_ROW && choice.model !== EMBEDDING_NONE ? { ...row, options: { ...options, model: choice.model, dimension: choice.dimensions } } : row;
  });
}

/** The choice and the state of the change: one per host. */
export class EmbeddingChoiceRuntime {
  change: EmbeddingChange = IDLE_EMBEDDING_CHANGE;
  private run = 0;
  private held: EmbeddingChoice | null;

  constructor(readonly path: string | undefined) {
    this.held = readEmbeddingChoice(path);
  }

  current(): EmbeddingChoice | null {
    return this.held;
  }

  write(choice: EmbeddingChoice | null): void {
    if (this.path !== undefined) {
      if (choice === null) {
        rmSync(this.path, { force: true });
      } else {
        mkdirSync(dirname(this.path), { recursive: true });
        const temporary = `${this.path}.tmp`;
        writeFileSync(temporary, `${JSON.stringify({ version: 1, ...choice }, null, 2)}\n`);
        renameSync(temporary, this.path);
      }
    }
    this.held = choice;
  }

  nextRun(): number {
    this.run += 1;
    return this.run;
  }

  dispatch(event: EmbeddingChangeEvent): boolean {
    const next = stepEmbeddingChange(this.change, event);
    this.change = next.state;
    return next.applied;
  }
}

export type EmbeddingHost = {
  readonly tenant: string;
  readonly kernel: IKernel;
  readonly client: AiClient;
  readonly embeddingChoice: EmbeddingChoiceRuntime;
  bus(): Promise<Bus>;
  embedding(): MemoryEmbedding | null;
  models(): Promise<readonly ModelOffering[]>;
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
  /** Resolves when no drain pass that began before the call is still running. */
  settleDrains(): Promise<void>;
  /** Starts the drain loop when the host runs it and it is not running, and wakes it. */
  wakeEmbeddingLoop(): void;
};

export type EmbeddingProgress = { readonly pending: number; readonly givenUp: number; readonly embedded: number; readonly total: number };

export type EmbeddingState = {
  readonly model: string;
  readonly dimensions: number | null;
  readonly chosen: boolean;
  readonly maxDimensions: number;
  readonly change: { readonly state: EmbeddingChangeState; readonly reason: string | null };
  readonly progress: EmbeddingProgress | null;
};

const KINDS = [VectorOwnerKind.MemoryFact, VectorOwnerKind.Edge, VectorOwnerKind.TurnSummary, VectorOwnerKind.FileUnit] as const;

async function progressOf(host: EmbeddingHost, model: string): Promise<EmbeddingProgress> {
  return await host.withEnv(async (env) => {
    const limit = host.embedding()?.maxAttempts;
    const [factsPending, factsGivenUp, factModels] = await env.uow.memories.embeddingStatus(host.tenant, limit);
    let pending = factsPending;
    let givenUp = factsGivenUp;
    let embedded = factModels[model] ?? 0;
    for (const kind of KINDS.filter((one) => one !== VectorOwnerKind.MemoryFact)) {
      const counts = await env.uow.embeddingJobs.statusCounts(host.tenant, kind, limit);
      pending += counts.pending;
      givenUp += counts.given_up;
      embedded += (await env.uow.vectors.modelCounts(host.tenant, kind))[model] ?? 0;
    }
    return { pending, givenUp, embedded, total: pending + givenUp + embedded };
  });
}

export async function getEmbedding(host: EmbeddingHost): Promise<EmbeddingState> {
  const current = host.embedding();
  const model = current?.model ?? EMBEDDING_NONE;
  const change = host.embeddingChoice.change;
  return {
    model,
    dimensions: current?.dimensions ?? null,
    chosen: host.embeddingChoice.current() !== null,
    maxDimensions: EMBEDDING_MAX_DIMENSIONS,
    change: { state: change.state, reason: change.state === EmbeddingChangeState.Failed ? change.reason : null },
    progress: current === null ? null : await progressOf(host, model),
  };
}

const isEmbedder = (offering: ModelOffering): boolean => [...(offering.capabilities.output.modalities ?? [])].map(String).includes(AiOutputModality.Embeddings);

async function probeDimensions(host: EmbeddingHost, model: string): Promise<number> {
  const turn = await host.client.embed(model, [PROBE_TEXT]);
  if (isAiCallError(turn)) {
    throw new SessionRefused(AiErrorCode.EmbeddingProbeFailed, `${model} did not embed a probe text: ${turn.message}`);
  }
  const vector = turn.message.content.find((part) => part.kind === AiContentKind.Embedding) as { vector: readonly number[] } | undefined;
  if (vector === undefined || vector.vector.length === 0) {
    throw new SessionRefused(AiErrorCode.EmbeddingProbeFailed, `${model} gave no vector for a probe text`);
  }
  return vector.vector.length;
}

const tooLarge = (size: number): SessionRefused =>
  new SessionRefused(AiErrorCode.EmbeddingDimensionsTooLarge, `vectors of ${size} dimensions are too large: an index holds at most ${EMBEDDING_MAX_DIMENSIONS}`);

async function switchSeam(host: EmbeddingHost, choice: EmbeddingChoice): Promise<void> {
  const rows = host.kernel.snapshot().plugins;
  const id = [SEAM_ROW, HOST_SEAM_ROW].find((one) => rows.some((row) => row.id === one));
  if (id === undefined) {
    throw new SessionRefused(AiErrorCode.InvalidInput, "no embedding row is mounted: the embedding seam is not provided by a row of this host");
  }
  const service = host.kernel.root.get("embedding") as EmbeddingService | undefined;
  const { model: _model, dimensions: _dimensions, chosen: _chosen, ...kept } = service?.given ?? { model: EMBEDDING_NONE };
  await host.kernel.replace(id, { options: embeddingOptionsWith(kept, choice) });
  const failed = host.kernel.snapshot().plugins.find((row) => row.id === id)?.error;
  if (failed !== undefined) {
    throw new SessionRefused(AiErrorCode.InvalidInput, `the embedding row did not mount with the new model: ${failed}`);
  }
  if (choice.model !== EMBEDDING_NONE && rows.some((row) => row.id === NOTES_ROW && row.enabled)) {
    await host.kernel.replace(NOTES_ROW, { options: { model: choice.model, dimension: choice.dimensions } }).catch((error: unknown) => console.warn("notes-data did not follow the new embedding model", error));
  }
}

async function announce(host: EmbeddingHost, data: EmbeddingChangedData): Promise<void> {
  await publishHostEvent(host, EventType.EmbeddingChanged, data.model, { ...data });
}

export type SetEmbeddingInput = { readonly model: string; readonly dimensions?: number; readonly confirm: boolean };
export type SetEmbeddingOutput = { readonly status: EmbeddingSetStatus; readonly queued: number; readonly embedding: EmbeddingState };

/**
 * Choose the host-wide embedding model. Order, so no old-model vector is written after the requeue: store the choice, switch the
 * seam (new drain passes use the new model), wait for the drain passes already running, requeue every owner, wake the loop.
 * A change to a model without `confirm` checks the address and stores nothing.
 */
export async function setEmbedding(host: EmbeddingHost, input: SetEmbeddingInput): Promise<SetEmbeddingOutput> {
  const runtime = host.embeddingChoice;
  if (embeddingChangeBusy(runtime.change)) {
    throw new SessionRefused(AiErrorCode.InvalidInput, "an embedding change is already running");
  }
  const model = input.model.trim();
  const none = model === EMBEDDING_NONE;
  if (!none && !(await host.models()).some((offering) => offering.address === model && isEmbedder(offering))) {
    throw new SessionRefused(AiErrorCode.UnknownEmbeddingModel, `"${model}" is not an embedding model of the catalogue`);
  }
  if (input.dimensions !== undefined && input.dimensions > EMBEDDING_MAX_DIMENSIONS) {
    throw tooLarge(input.dimensions);
  }
  const current = host.embedding();
  const same = none ? current === null : current?.model === model && (input.dimensions === undefined || input.dimensions === current.dimensions);
  const retryRequeue = input.confirm && runtime.change.state === EmbeddingChangeState.Failed;
  if (same && !retryRequeue) {
    return { status: EmbeddingSetStatus.Unchanged, queued: 0, embedding: await getEmbedding(host) };
  }
  if (!none && !input.confirm) {
    return { status: EmbeddingSetStatus.NeedsConfirm, queued: 0, embedding: await getEmbedding(host) };
  }
  const run = runtime.nextRun();
  runtime.dispatch({ kind: E.Submit, run, model });
  const before = runtime.current();
  let switched = false;
  try {
    const dimensions = none ? null : (input.dimensions ?? (await probeDimensions(host, model)));
    if (dimensions !== null && dimensions > EMBEDDING_MAX_DIMENSIONS) {
      throw tooLarge(dimensions);
    }
    runtime.dispatch({ kind: E.Resolved, run, dimensions });
    const choice: EmbeddingChoice = { model, dimensions };
    runtime.write(choice);
    await switchSeam(host, choice);
    switched = true;
    runtime.dispatch({ kind: E.Switched, run });
    await host.settleDrains();
    const queued = none ? 0 : await host.withEnv((env) => requeueEmbeddings(env, model, { tenant: host.tenant }));
    runtime.dispatch({ kind: E.Requeued, run, queued });
    host.wakeEmbeddingLoop();
    await announce(host, { model, dimensions, state: EmbeddingChangeState.Applied });
    return { status: EmbeddingSetStatus.Applied, queued, embedding: await getEmbedding(host) };
  } catch (error) {
    if (!switched) {
      runtime.write(before);
    }
    runtime.dispatch({ kind: E.Failed, run, reason: error instanceof Error ? error.message : String(error) });
    await announce(host, { model: host.embedding()?.model ?? EMBEDDING_NONE, dimensions: host.embedding()?.dimensions ?? null, state: EmbeddingChangeState.Failed });
    throw error;
  }
}
