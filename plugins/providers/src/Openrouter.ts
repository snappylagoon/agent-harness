import { OpenRouterConnectionSchema } from "./Connection";
import { HttpProtocol, defineProviderPlugin } from "./Serve";

export { ProviderPluginOptionsSchema as OpenRouterOptionsSchema } from "./Serve";

export default defineProviderPlugin({
  name: "provider-openrouter",
  protocol: HttpProtocol.OpenRouter,
  connection: OpenRouterConnectionSchema,
  describe: () => "OpenRouter",
});
