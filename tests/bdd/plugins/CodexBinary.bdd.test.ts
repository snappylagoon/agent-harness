import { runFeatures } from "../Gherkin";
import { GatewayWorld, gatewaySteps } from "./ModelGateway/GatewaySteps";

const installed = Bun.which("codex") !== null;

runFeatures({
  dir: `${import.meta.dir}/ModelGatewayLive`,
  registry: gatewaySteps,
  world: () => new GatewayWorld(),
  after: (world) => world.dispose(),
  skip: () => (installed ? null : "the codex CLI is not installed"),
  timeoutMs: 120_000,
});
