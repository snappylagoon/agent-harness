import { runFeatures } from "../Gherkin";
import { GatewayWorld, gatewaySteps } from "./ModelGateway/GatewaySteps";

runFeatures({
  dir: `${import.meta.dir}/ModelGateway`,
  registry: gatewaySteps,
  world: () => new GatewayWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
