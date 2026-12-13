// The app version shown under the title of the new-session landing. Vite replaces `__APP_VERSION__` at build time (the `define` of
// vite.config.ts, read from package.json). It is declared here, not in env.d.ts, because the tests compile this file without that one.
// Unbuilt (tests) there is no such constant, so the fallback keeps the page rendering.

declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0-dev";
