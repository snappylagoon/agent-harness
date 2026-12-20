import { AnthropicConnectionSchema } from "./Connection";
import { HttpProtocol, defineProviderPlugin } from "./Serve";

export { ProviderPluginOptionsSchema as AnthropicOptionsSchema } from "./Serve";

export default defineProviderPlugin({
  name: "provider-anthropic",
  protocol: HttpProtocol.AnthropicMessages,
  connection: AnthropicConnectionSchema,
  describe: () => "Anthropic Messages",
});
