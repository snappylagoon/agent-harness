/**
 * A model behind the API a CLI speaks: for a CLI that can reach only one vendor's API (Claude Code: Anthropic's Messages;
 * Codex: OpenAI's Responses), a local gateway that translates each request into a call of the agent's own client, so the
 * CLI runs on any model the client has. The hexagon: the canonical form is the Agent Harness transcript (the transcript's parts in, built into a `ChatRequest` for the client; `AiStreamEvent`
 * out); `codecs/` are the pure translations (`anthropic`, `openai-chat`, `openai-responses`); `Gateway.ts` is the server a
 * turn starts and stops. `docs/MODEL_GATEWAY.md` has the design and how to add another CLI.
 *
 * EXPERIMENTAL (docs/EXPERIMENTAL.md): no stability promise; it may change or be removed.
 */

export { CODECS, AiModelGateway, MAX_CACHE_POINTS, startModelGateway } from "./Gateway";
export type { GatewayOptions, GatewayRequestLog } from "./Gateway";
export { GatewayRequestError } from "./Codec";
export type { EncodeOptions, GatewayRequest, IGatewayCodec } from "./Codec";
export { anthropicCodec, openAiChatCodec, openAiResponsesCodec } from "./codecs";
