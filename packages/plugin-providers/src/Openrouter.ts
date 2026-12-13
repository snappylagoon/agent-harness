import { OpenRouterConnectionSchema } from "./Connection";
import { HttpProtocol, defineProviderPlugin } from "./Serve";

export { ProviderPluginOptionsSchema as OpenRouterOptionsSchema } from "./Serve";

/**
 * The OpenRouter binding: one `providers` entry per provider row with protocol `openrouter`, from the row's `connection` (`base_url`,
 * `referer`, `title`, `read_timeout`, `attempts`, `headers`) and its `credential_ref` (required). The request's routing fields
 * (`provider`, `models`) pass through as they are.
 */
export default defineProviderPlugin({
  name: "provider-openrouter",
  protocol: HttpProtocol.OpenRouter,
  connection: OpenRouterConnectionSchema,
  describe: () => "OpenRouter",
});
