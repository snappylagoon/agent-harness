import { createRequire } from "node:module";

const legacy = createRequire(import.meta.url)("typescript-legacy");

Bun.plugin({
  name: "typescript-legacy",
  setup(build) {
    build.module("typescript", () => ({ exports: { ...legacy, default: legacy }, loader: "object" }));
  },
});
