import { OpenAiConnectionSchema } from "./Connection";
import { DEFAULT_OPENAI_BASE_URL, HttpProtocol, defineProviderPlugin } from "./Serve";

export { ProviderPluginOptionsSchema as OpenAiOptionsSchema } from "./Serve";

export default defineProviderPlugin({
  name: "provider-openai",
  protocol: HttpProtocol.OpenAi,
  connection: OpenAiConnectionSchema,
  describe: (connection) => `OpenAI-compatible at ${String(connection["base_url"] ?? DEFAULT_OPENAI_BASE_URL)}`,
});
