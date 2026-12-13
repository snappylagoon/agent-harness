import { GoogleConnectionSchema } from "./Connection";
import { HttpProtocol, defineProviderPlugin } from "./Serve";

export { ProviderPluginOptionsSchema as GoogleOptionsSchema } from "./Serve";

/**
 * The Google Gemini binding: one `providers` entry per provider row with protocol `gemini_generate_content`, from the row's
 * `connection` (`base_url`, `read_timeout`, `attempts`, `headers`) and its `credential_ref` (required).
 */
export default defineProviderPlugin({
  name: "provider-google",
  protocol: HttpProtocol.GeminiGenerateContent,
  connection: GoogleConnectionSchema,
  describe: () => "Google Gemini",
});
