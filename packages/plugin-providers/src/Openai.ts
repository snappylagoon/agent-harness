import { OpenAiConnectionSchema } from "./Connection";
import { DEFAULT_OPENAI_BASE_URL, HttpProtocol, defineProviderPlugin } from "./Serve";

export { ProviderPluginOptionsSchema as OpenAiOptionsSchema } from "./Serve";

/**
 * The OpenAI-compatible binding (OpenAI itself, vLLM, LM Studio, llama.cpp, a gateway): one `providers` entry per provider row of
 * `config/model_providers.yaml` with protocol `openai`, from the row's `connection` (`base_url`, `read_timeout`, `attempts`, `headers`,
 * `max_tokens_field`) and `credential_ref`. A local server needs no credential. Nothing is built until a call needs it.
 */
export default defineProviderPlugin({
  name: "provider-openai",
  protocol: HttpProtocol.OpenAi,
  connection: OpenAiConnectionSchema,
  describe: (connection) => `OpenAI-compatible at ${String(connection["base_url"] ?? DEFAULT_OPENAI_BASE_URL)}`,
});
