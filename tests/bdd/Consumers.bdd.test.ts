import { rmSync } from "node:fs";
import { dirname } from "node:path";

import { runFeatures } from "./Gherkin";
import { ConsumersWorld, consumerSteps } from "./ConsumersSteps";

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
