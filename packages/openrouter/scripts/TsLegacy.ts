// Preload for the generator process only. @hey-api/openapi-ts uses the TypeScript compiler API
// (ts.SyntaxKind, factory), which the native TypeScript 7 package does not provide. The package
// keeps TypeScript 7 for type checking and has `typescript-legacy` (an exact 5.9.3 alias) just
// for the generator; this virtual module answers the generator's `import "typescript"` with it.
import { createRequire } from "node:module";

const legacy = createRequire(import.meta.url)("typescript-legacy");

Bun.plugin({
  name: "typescript-legacy",
  setup(build) {
    build.module("typescript", () => ({ exports: { ...legacy, default: legacy }, loader: "object" }));
  },
});
