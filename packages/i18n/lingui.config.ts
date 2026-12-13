import { defineConfig } from "@lingui/cli";
import { formatter } from "@lingui/format-json";
import { root, validateDescriptors } from "./scripts/Catalogs";

/** Optional standard Lingui CLI interoperability; runtime output is build-owned by Catalogs.ts. */
export default defineConfig({
  sourceLocale: "en",
  locales: ["en"],
  format: formatter({ origins: false, lineNumbers: false }),
  catalogs: [{ path: "<rootDir>/.tmp/lingui/{locale}", include: ["<rootDir>/packages/i18n/catalogs/source", "<rootDir>/apps/agent-harness-app/src/locales"] }],
  rootDir: root,
  extractors: [{
    match: (filename) => filename.endsWith(".messages.json"),
    extract: (_filename, code, emit) => { for (const descriptor of validateDescriptors(JSON.parse(code))) emit(descriptor); },
  }],
});
