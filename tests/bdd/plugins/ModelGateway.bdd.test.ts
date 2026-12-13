import { runFeatures } from "../Gherkin";
import { GatewayWorld, gatewaySteps } from "./ModelGateway/GatewaySteps";

// The model gateway: the pure codecs (Anthropic Messages, OpenAI Chat Completions, OpenAI Responses) against exact fixtures, and
// the local server over raw HTTP against a scripted model. Offline; no CLI is started.
runFeatures({
  dir: `${import.meta.dir}/ModelGateway`,
  registry: gatewaySteps,
  world: () => new GatewayWorld(),
  after: (world) => world.dispose(),
  timeoutMs: 30_000,
});
