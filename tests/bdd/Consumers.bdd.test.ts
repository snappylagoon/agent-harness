import { rmSync } from "node:fs";
import { dirname } from "node:path";

import { runFeatures } from "./Gherkin";
import { ConsumersWorld, consumerSteps } from "./ConsumersSteps";

// The examples run as subprocesses (offline, no network, no keys): what a repository that builds on the packages would run.
runFeatures({
  dir: `${import.meta.dir}/features/consumers`,
  registry: consumerSteps,
  world: () => new ConsumersWorld(),
  after: (world) => {
    if (world.project !== null) {
      rmSync(dirname(world.project), { recursive: true, force: true });
    }
  },
  timeoutMs: 30_000,
});
