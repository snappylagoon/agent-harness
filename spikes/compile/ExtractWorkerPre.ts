// Runs before the product's worker module (ExtractWorker.ts imports it first). The product worker does `import(spec.module)` where
// `spec.module` is the extractor file's `import.meta.url`, which in a compiled executable is the executable's own URL. Importing that
// resolves to the executable's main module (it hangs or re-runs the program), so before the product's handler sees a job this listener
// rewrites `spec.module` to a virtual module that holds the shipped extractors. Listeners run in the order they were added, and this
// file's evaluation is first.
import * as shipped from "@agent-harness/plugin-extractors";

const VIRTUAL = "embedded-extractors:all";
Bun.plugin({
  name: "embedded-extractors",
  setup(build) {
    build.module(VIRTUAL, () => ({ exports: { ...shipped }, loader: "object" }));
  },
});
addEventListener("message", (event: MessageEvent) => {
  const spec = (event.data as { spec?: { module: string } } | undefined)?.spec;
  if (spec !== undefined) spec.module = VIRTUAL;
});
