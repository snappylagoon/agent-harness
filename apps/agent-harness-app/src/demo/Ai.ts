import { AI_PREFIX, createAiClient } from "@agent-harness/client-sdk";
import type { AiClient, FetchLike } from "@agent-harness/client-sdk";

import { capabilities, kindByPath } from "../../../../packages/core/src/ai/Kinds";
import { AiErrorCode } from "../../../../packages/core/src/ErrorCodes";

// The model API in the demo world: a fake `fetch` under AI_PREFIX that answers the capabilities (the kinds table, as the server lists it)
// and the models (the demo catalogue, in the OpenRouter models-list shape, honouring `output_modalities`). Any other path of a kind is a
// 501 `kind_not_implemented`: the demo calls no model.

export type DemoAiModel = { readonly id: string; readonly name: string; readonly outputModalities: readonly string[] };

const ORIGIN = "http://demo.local";
const JSON_HEADERS = { "Content-Type": "application/json" };

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const failure = (status: number, code: string, message: string): Response => json(status, { error: { code: status, message, metadata: { reason: code } } });

const modelCard = (model: DemoAiModel) => ({
  id: model.id,
  canonical_slug: model.id,
  name: model.name,
  created: 0,
  context_length: 200_000,
  architecture: { input_modalities: ["text"], output_modalities: [...model.outputModalities] },
  top_provider: { is_moderated: false },
  pricing: { prompt: "0", completion: "0" },
  supported_parameters: [],
});

export function createDemoAiFetch(models: readonly DemoAiModel[]): FetchLike {
  return async (input, init) => {
    const url = new URL(input);
    const suffix = url.pathname.startsWith(`${AI_PREFIX}/`) ? url.pathname.slice(AI_PREFIX.length + 1) : null;
    const method = init?.method ?? "GET";
    if (suffix === "capabilities" && method === "GET") {
      return json(200, capabilities());
    }
    if (suffix === "models" && method === "GET") {
      const wanted = (url.searchParams.get("output_modalities") ?? "").split(",").filter((word) => word !== "");
      const shown = wanted.length === 0 || wanted.includes("all") ? models : models.filter((model) => model.outputModalities.some((one) => wanted.includes(one)));
      return json(200, { data: shown.map(modelCard) });
    }
    const named = suffix === null ? null : kindByPath(suffix.replace(/\/models$/, ""));
    return failure(501, AiErrorCode.KindNotImplemented, named === null ? "The demo serves no such path" : `The demo does not call models: ${named.id}`);
  };
}

export function createDemoAi(models: readonly DemoAiModel[]): AiClient {
  return createAiClient({ baseUrl: ORIGIN, token: "demo", fetch: createDemoAiFetch(models) });
}
