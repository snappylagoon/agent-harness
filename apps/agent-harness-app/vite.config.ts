import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { devPort } from "./DevPort";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version), __APP_BUNDLE_VERSION__: JSON.stringify(process.env["AGENT_HARNESS_BUNDLE_VERSION"] ?? "bundled") },
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) }, dedupe: ["react", "react-dom"] },
  clearScreen: false,
  server: { port: devPort(process.env), strictPort: true, headers: { "Cache-Control": "no-store" } },
  build: {
    target: "es2022",
    outDir: "dist",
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
