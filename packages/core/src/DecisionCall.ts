
import type { DecisionsRequest, DecisionsResult, ExtractionsRequest, ExtractionsResult, RerankRequest, RerankResult } from "@agent-harness/openrouter";

import { requestError } from "./bindings/Errors";
import type { DecisionCallOptions } from "./decisions/LlmDecider";
import { boxQuestionRefusal } from "./decisions/Questions";
import type { AiCallError } from "./Errors";
import { AiErrorCode } from "./ErrorCodes";
import type { ChatRoute, IAiBinding } from "./Execution";
import { isAiCallError } from "./generation/Result";
import type { AiResolvedModel } from "./models/Catalogue";

export type KindOffering = {
  readonly binding: IAiBinding;
  readonly resolved: AiResolvedModel;
  readonly route: ChatRoute;
  readonly wireId: string;
};

async function overOfferings<T>(
  offerings: readonly KindOffering[],
  kind: string,
  call: (offering: KindOffering) => Promise<T | AiCallError> | null,
  signal?: AbortSignal,
): Promise<T | AiCallError> {
  let last: AiCallError | null = null;
  for (const [at, offering] of offerings.entries()) {
    if (signal?.aborted === true) {
      return requestError(AiErrorCode.Canceled, "the call was canceled");
    }
    const pending = call(offering);
    const answer =
      pending === null
        ? requestError(AiErrorCode.UnsupportedKind, `provider '${offering.route.provider.id}' serves no ${kind}`)
        : await pending;
    if (!isAiCallError(answer)) {
      return answer;
    }
    last = answer;
    if (!(answer.retryable && at < offerings.length - 1)) {
      return answer;
    }
  }
  return last ?? requestError(AiErrorCode.NoRoute, `no offering can answer this ${kind} call`);
}

export async function decideOver(offerings: readonly KindOffering[], request: DecisionsRequest, signal?: AbortSignal, options?: DecisionCallOptions): Promise<DecisionsResult | AiCallError> {
  const refusal = boxQuestionRefusal(request);
  if (refusal !== null) {
    return refusal;
  }
  return overOfferings(
    offerings,
    "decisions",
    (offering) => offering.binding.decide?.({ ...request, model: offering.wireId }, offering.route, signal, options) ?? null,
    signal,
  );
}

export async function rerankOver(offerings: readonly KindOffering[], request: RerankRequest, signal?: AbortSignal): Promise<RerankResult | AiCallError> {
  return overOfferings(
    offerings,
    "rerank",
    (offering) => offering.binding.rerank?.({ ...request, model: offering.wireId }, offering.route, signal) ?? null,
    signal,
  );
}

export async function extractOver(offerings: readonly KindOffering[], request: ExtractionsRequest, signal?: AbortSignal): Promise<ExtractionsResult | AiCallError> {
  return overOfferings(
    offerings,
    "extractions",
    (offering) => offering.binding.extract?.({ ...request, model: offering.wireId }, offering.route, signal) ?? null,
    signal,
  );
}
