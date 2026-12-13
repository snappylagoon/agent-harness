import type { RerankRequest } from "@agent-harness/openrouter";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import {
  type AiCallError,
  AiErrorCode,
  band,
  readRerank,
  rerankRequest,
  type RankedDocument,
  type RerankDocument,
  type IAiDecider,
  isAiCallError,
  ENDPOINT_KINDS,
  OPERATIONS,
} from "@agent-harness/core";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { AiUsage } from "@agent-harness/core/generation/index";
import type { z } from "zod";
import type { RerankExecutorSchema } from "../records/Settings";
import type { CatalogueInput, RecallInput } from "./Chat";
import type { ExecutorAnswer, ExecutorCall, IOperationExecutor } from "./Executor";

/**
 * The rerank executor: the `rerank` endpoint of an operation's chain. A reranker scores each candidate for the request; the entry's
 * thresholds cut the scores into three bands: at or above `high` a candidate is picked, at or below `low` it is dropped, and in
 * between it is uncertain. `max_picks` caps what one run picks (the best scores stay).
 *
 * The confidence is the fraction of candidates OUTSIDE the uncertain band, and 1 when none is uncertain. When any is uncertain the
 * executor reports a confidence just below the entry's floor (`min_confidence`, else 1), so the chain hands over to the next
 * executor, the LLM leg, and hands it the uncertain candidates ONLY as its input (`handover`): the LLM judges the band, not the whole
 * set, and its picks are merged with the reranker's. A candidate the provider did not score is uncertain.
 *
 * `catalogue.select` ranks the unloaded tools and skills (`server:name: description` lines); `memory.recall` ranks the candidate facts.
 */

/** What the rerank executor needs of a client: `AiClient` has it. */
export type IReranker = Pick<IAiDecider, "rerank">;

export type RerankExecutorDeps = {
  readonly client: IReranker;
  readonly redact: ((text: string) => string) | null;
};

type RerankEntry = z.infer<typeof RerankExecutorSchema>;

/** How far under the floor an uncertain band puts the reported confidence, so that it is never at it. */
const BELOW_FLOOR = 1e-6;

function failure(code: AiErrorCode, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false });
}

type Candidates<T> = {
  readonly query: string;
  readonly documents: readonly RerankDocument[];
  /** The candidate of a document id. */
  readonly by: ReadonlyMap<string, T>;
};

/** The bands of a ranking: ids picked (best first, capped), ids uncertain (in the order given), and how many were dropped. */
export function bandsOf(
  documents: readonly RerankDocument[],
  ranked: readonly RankedDocument[],
  entry: Pick<RerankEntry, "high" | "low" | "max_picks">,
): { readonly picked: string[]; readonly uncertain: string[]; readonly dropped: number } {
  const scores = new Map(ranked.map((one) => [one.id, one.score]));
  const picked: string[] = [];
  const uncertain: string[] = [];
  let dropped = 0;
  for (const one of ranked) {
    if (band(one.score, entry.high, entry.low) === "pick") {
      picked.push(one.id);
    }
  }
  for (const document of documents) {
    const score = scores.get(document.id);
    const where = score === undefined ? "uncertain" : band(score, entry.high, entry.low);
    if (where === "uncertain") {
      uncertain.push(document.id);
    } else if (where === "drop") {
      dropped += 1;
    }
  }
  return { picked: entry.max_picks === undefined ? picked : picked.slice(0, entry.max_picks), uncertain, dropped };
}

/** The confidence of a ranking: 1 with nothing uncertain, else the share outside the band, held under the floor. */
export function rerankConfidence(total: number, uncertain: number, floor: number | undefined): number {
  if (uncertain === 0 || total === 0) {
    return 1;
  }
  return Math.min((total - uncertain) / total, Math.max(0, (floor ?? 1) - BELOW_FLOOR));
}

function usageOf(total: number | undefined): AiUsage {
  return { inputTokens: total ?? 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] };
}

function catalogueCandidates(input: CatalogueInput, loaded: ReadonlySet<string>): Candidates<{ skill?: string; tool?: { server: string; name: string } }> {
  const by = new Map<string, { skill?: string; tool?: { server: string; name: string } }>();
  const documents: RerankDocument[] = [];
  for (const tool of input.tools) {
    if (loaded.has(tool.name) || loaded.has(`${tool.server}:${tool.name}`)) {
      continue;
    }
    const id = `tool:${tool.server}:${tool.name}`;
    by.set(id, { tool: { server: tool.server, name: tool.name } });
    documents.push({ id, text: `${tool.server}:${tool.name}: ${tool.description}` });
  }
  for (const skill of input.skills) {
    if (loaded.has(skill.name)) {
      continue;
    }
    const id = `skill:${skill.name}`;
    by.set(id, { skill: skill.name });
    documents.push({ id, text: `${skill.name}: ${skill.description}` });
  }
  return { query: input.incoming, documents, by };
}

function recallCandidates(input: RecallInput): Candidates<string> {
  const by = new Map(input.candidates.map(([id]) => [id, id] as const));
  const documents = input.candidates.map(([id, kind, statement]) => ({ id, text: `${kind}: ${statement}` }));
  return { query: input.incoming, documents, by };
}

/** The rerank executor over `deps`: the `rerank` entry of a chain. */
export function rerankExecutor(deps: RerankExecutorDeps): IOperationExecutor<never, unknown> {
  return {
    async run(call: ExecutorCall<never>): Promise<ExecutorAnswer<unknown> | AiCallError> {
      const entry = call.executor as ExecutorCall<unknown>["executor"];
      if (entry.endpoint !== ENDPOINT_KINDS.Rerank) {
        return failure(AiErrorCode.InvalidRequest, "the rerank executor was given an entry of another endpoint");
      }
      const clean = (text: string): string => (deps.redact === null ? text : deps.redact(text));
      const isCatalogue = call.operation === OPERATIONS["catalogue.select"].id;
      if (!isCatalogue && call.operation !== OPERATIONS["memory.recall"].id) {
        return failure(AiErrorCode.InvalidRequest, `the rerank executor does not run ${call.operation}`);
      }
      const catalogue = isCatalogue ? (call.input as CatalogueInput) : null;
      const recall = isCatalogue ? null : (call.input as RecallInput);
      const loaded = new Set([...(catalogue?.loaded ?? []), ...call.history.filter((item) => item.kind === "loaded").map((item) => item.text)]);
      const found = catalogue === null ? recallCandidates(recall as RecallInput) : catalogueCandidates(catalogue, loaded);
      if (found.query.trim() === "" || found.documents.length === 0) {
        return failure(AiErrorCode.InvalidRequest, "there is nothing to rank");
      }
      const documents = found.documents.map((document) => ({ id: document.id, text: clean(document.text) }));
      const request: RerankRequest = {
        ...rerankRequest({ model: call.model, query: clean(found.query), documents }),
        ...(entry.provider === undefined ? {} : { provider: entry.provider as RerankRequest["provider"] }),
      };
      const result = await deps.client.rerank(request, call.signal);
      if (isAiCallError(result)) {
        return result;
      }
      const read = readRerank(documents, result);
      if (read.status === "invalid") {
        return failure(AiErrorCode.InvalidOutput, `the reranker's answer was not usable: ${read.reason}`);
      }
      // the entry's own cap wins; else the operation's option (catalogue: `max_picks`, 5 by default, a per-turn cap as a turn has one run)
      const cap = entry.max_picks ?? (isCatalogue && typeof call.options["max_picks"] === "number" ? call.options["max_picks"] : undefined);
      const bands = bandsOf(documents, read.ranked, { ...entry, ...(cap === undefined ? {} : { max_picks: cap }) });
      const usage = usageOf(result.usage?.total_tokens);
      const base = { usage, address: call.model, caller: null };
      const confidence = rerankConfidence(documents.length, bands.uncertain.length, entry.min_confidence);
      const features = { query: found.query, candidates: documents.map((document) => document.id), picked: bands.picked, uncertain: bands.uncertain };
      const common = {
        confidence,
        provider: result.provider ?? null,
        generationId: result.id ?? null,
        usage,
        ...(result.usage?.cost === undefined ? {} : { cost: result.usage.cost }),
        features,
      };
      if (catalogue !== null) {
        const picks = bands.picked.map((id) => found.by.get(id) as { skill?: string; tool?: { server: string; name: string } });
        const inBand = bands.uncertain.map((id) => found.by.get(id) as { skill?: string; tool?: { server: string; name: string } });
        const selection = {
          skills: picks.flatMap((one) => (one.skill === undefined ? [] : [one.skill])),
          tools: picks.flatMap((one) => (one.tool === undefined ? [] : [one.tool])),
          reason: "",
          ...base,
        };
        const narrowed: CatalogueInput = {
          ...catalogue,
          skills: catalogue.skills.filter((skill) => inBand.some((one) => one.skill === skill.name)),
          tools: catalogue.tools.filter((tool) => inBand.some((one) => one.tool?.server === tool.server && one.tool.name === tool.name)),
        };
        return {
          value: { ...selection, uncertain: { skills: narrowed.skills.map((skill) => skill.name), tools: narrowed.tools.map((tool) => ({ server: tool.server, name: tool.name })) } },
          ...common,
          ...(bands.uncertain.length === 0
            ? {}
            : {
                // the LLM leg judges the uncertain band only; what it picks is added to what the reranker picked
                handover: {
                  input: narrowed,
                  merge: (value: unknown): unknown => {
                    const judged = value as { skills: readonly string[]; tools: readonly { server: string; name: string }[] };
                    return {
                      ...judged,
                      skills: [...selection.skills, ...judged.skills.filter((name) => !selection.skills.includes(name))],
                      tools: [...selection.tools, ...judged.tools.filter((one) => !selection.tools.some((have) => have.server === one.server && have.name === one.name))],
                    };
                  },
                },
              }),
        };
      }
      const input = recall as RecallInput;
      const kept = new Set(bands.picked);
      const candidates = input.candidates.filter(([id]) => bands.uncertain.includes(id));
      return {
        value: { ids: input.candidates.map(([id]) => id).filter((id) => kept.has(id)), ...base },
        ...common,
        ...(candidates.length === 0
          ? {}
          : {
              handover: {
                input: { ...input, candidates },
                merge: (value: unknown): unknown => {
                  const judged = value as { ids: readonly string[] };
                  const all = new Set([...kept, ...judged.ids]);
                  return { ...judged, ids: input.candidates.map(([id]) => id).filter((id) => all.has(id)) };
                },
              },
            }),
      };
    },
  };
}
