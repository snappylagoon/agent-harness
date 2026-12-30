import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { devPort } from "./DevPort";
import { isolatedBuildDirectory, isolatedCatalogModule } from "./scripts/IsolatedBuild";
import { resolve } from "node:path";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

const isolated = isolatedBuildDirectory();
const root = fileURLToPath(new URL("../..", import.meta.url));
export default defineConfig({
  ...(isolated ? { cacheDir: resolve(isolated, "vite-cache") } : {}),
  define: { __APP_VERSION__: JSON.stringify(version), __APP_BUNDLE_VERSION__: JSON.stringify(process.env["AGENT_HARNESS_BUNDLE_VERSION"] ?? "bundled") },
  plugins: [react(), tailwindcss(), ...(isolated ? [{
    name: "isolated-i18n-catalogs", enforce: "pre" as const,
    resolveId(source: string, importer: string | undefined) { return isolatedCatalogModule(source, importer, root, isolated); },
  }] : [])],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) }, dedupe: ["react", "react-dom"] },
  clearScreen: false,
  server: { port: devPort(process.env), strictPort: true, headers: { "Cache-Control": "no-store" } },
  build: {
    target: "es2022",
    outDir: isolated ? resolve(isolated, "dist") : "dist",
    emptyOutDir: true,
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\/](react|react-dom|scheduler)[\/]/, priority: 30 },
            { name: "base-ui", test: /node_modules[\/](@base-ui|@floating-ui|tabbable)[\/]/, priority: 20 },
            { name: "zod", test: /node_modules[\/]zod[\/]/, priority: 10 },
          ],
        },
      },
    },
  },
});
