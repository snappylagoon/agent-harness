import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { devPort } from "./DevPort";

// The web UI is a plain Vite build; Tauri loads `dist` (src-tauri/tauri.conf.json) and `vite` serves it on a fixed port in development.
// `@/` is the app's own `src/` (components.json, tsconfig.json and the tests resolve it the same way).
// Screens, the command palette, the markdown renderer and the charts are loaded lazily (docs/APP.md, "Bundle"). What is left in the first
// load is split by library so that the entry chunk holds only the app's own shell and each library is cached on its own.
// The version shown on the new-session landing: the one in this package.json, fixed at build time (`src/lib/Version.ts`).
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

export default defineConfig({
  // `__APP_BUNDLE_VERSION__`: the id of this build for the sidecar's versioned web bundles (docs/SELF_EDIT.md); `bundled` unless a build sets AGENT_HARNESS_BUNDLE_VERSION
  define: { __APP_VERSION__: JSON.stringify(version), __APP_BUNDLE_VERSION__: JSON.stringify(process.env["AGENT_HARNESS_BUNDLE_VERSION"] ?? "bundled") },
  plugins: [react(), tailwindcss()],
  // one React for every importer (a second copy gives "Invalid hook call" and a blank window)
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) }, dedupe: ["react", "react-dom"] },
  clearScreen: false,
  // Development only: Vite serves its prebundled dependencies as immutable for a year under a `?v=<hash>` that stays the same until the lockfile
  // changes, while the chunks behind it are renamed whenever the set of dependencies changes (a merge adds a component, a dependency is
  // discovered late). A window that keeps its HTTP cache between runs, as WebView2 does, then mixes old and new chunks (two copies of React:
  // a blank window). `no-store` makes every development response fresh; the production build is untouched.
  // The port is 1420 unless AGENT_HARNESS_DEV_PORT sets another (the isolated desktop gate); strictPort makes a taken port fail.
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
