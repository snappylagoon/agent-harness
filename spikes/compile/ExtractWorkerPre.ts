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
