import { V1Path } from "@agent-harness/api/v1/Paths";
import { decisionsRequest, noulQuestion } from "@agent-harness/core/decisions/index";
import {
  zChatResult,
  zCreateEmbeddingsResponse,
  zCreateRerankResponse,
  zDecisionsResponse,
  zExtractionsResponse,
  zGenerationResponse,
  zGetModelsResponse,
  zListEndpointsResponse2,
  zMessagesResult,
  zModelsList,
  zResponsesResult,
} from "@agent-harness/openrouter";

// The cases of the model API family: one per implemented route. The URLs come from the paths module (which reads the kinds table), the
// schemas are the generated ones of the spec.

export const MODEL = "fake:scripted";
export const EMBED = "fake:embed";
export const CARD = "fake/scripted";

export type AiCase = {
  readonly name: string;
  readonly verb: "GET" | "POST";
  readonly path: string;
  readonly body?: unknown;
  readonly schema: { safeParse(value: unknown): { success: boolean } };
  /** The call leaves a generation record that is read back; absent for the routes that are reads themselves. */
  readonly records?: boolean;
};

const decide = decisionsRequest({ model: MODEL, state: "s", questions: { q: noulQuestion("yes?") } });

export const CHAT_BODY = { model: MODEL, messages: [{ role: "user", content: "hi" }] };

export const AI_CASES: readonly AiCase[] = [
  { name: "chat", verb: "POST", path: V1Path.ChatCompletions, body: CHAT_BODY, schema: zChatResult, records: true },
  { name: "responses", verb: "POST", path: V1Path.Responses, body: { model: MODEL, input: "hi" }, schema: zResponsesResult, records: true },
  { name: "messages", verb: "POST", path: V1Path.Messages, body: { model: MODEL, max_tokens: 50, messages: [{ role: "user", content: "hi" }] }, schema: zMessagesResult, records: true },
  { name: "embeddings", verb: "POST", path: V1Path.Embeddings, body: { model: EMBED, input: ["alpha beta"] }, schema: zCreateEmbeddingsResponse, records: true },
  { name: "rerank", verb: "POST", path: V1Path.Rerank, body: { model: MODEL, query: "q", documents: ["a"] }, schema: zCreateRerankResponse, records: true },
  { name: "decisions", verb: "POST", path: V1Path.Decisions, body: decide, schema: zDecisionsResponse, records: true },
  { name: "systemone", verb: "POST", path: V1Path.Systemone, body: decide, schema: zDecisionsResponse, records: true },
  { name: "extractions", verb: "POST", path: V1Path.Extractions, body: { model: MODEL, state: "Ann signed.", fields: { name: { type: "text" } } }, schema: zExtractionsResponse, records: true },
  { name: "models", verb: "GET", path: V1Path.Models, schema: zGetModelsResponse },
  { name: "embeddings models", verb: "GET", path: V1Path.EmbeddingsModels, schema: zModelsList },
  { name: "rerank models", verb: "GET", path: V1Path.RerankModels, schema: zModelsList },
  { name: "model endpoints", verb: "GET", path: `${V1Path.Models}/${CARD}/endpoints`, schema: zListEndpointsResponse2 },
];

export const generationSchema = zGenerationResponse;
