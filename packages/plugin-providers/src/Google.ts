import { GoogleConnectionSchema } from "./Connection";
import { HttpProtocol, defineProviderPlugin } from "./Serve";

export { ProviderPluginOptionsSchema as GoogleOptionsSchema } from "./Serve";

export default defineProviderPlugin({
  name: "provider-google",
  protocol: HttpProtocol.GeminiGenerateContent,
  connection: GoogleConnectionSchema,
  describe: () => "Google Gemini",
});
