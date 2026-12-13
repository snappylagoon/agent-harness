import { AnthropicConnectionSchema } from "./Connection";
import { HttpProtocol, defineProviderPlugin } from "./Serve";

export { ProviderPluginOptionsSchema as AnthropicOptionsSchema } from "./Serve";

/**
 * The Anthropic Messages binding: one `providers` entry per provider row with protocol `anthropic_messages`, from the row's `connection`
 * (`base_url`, `read_timeout`, `attempts`, `headers`, such as `anthropic-beta`) and its `credential_ref` (required).
 */
export default defineProviderPlugin({
  name: "provider-anthropic",
  protocol: HttpProtocol.AnthropicMessages,
  connection: AnthropicConnectionSchema,
  describe: () => "Anthropic Messages",
});
