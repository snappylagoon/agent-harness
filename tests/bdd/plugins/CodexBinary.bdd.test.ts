import { runFeatures } from "../Gherkin";
import { GatewayWorld, gatewaySteps } from "./ModelGateway/GatewaySteps";

// The real `codex app-server` (the binary is `codex`) on a scripted model through the local gateway: skipped where `codex` is not installed. No paid API is
// called: the gateway's model is scripted, and Codex's configuration is a throw-away home that points only at it.
const installed = Bun.which("codex") !== null;

runFeatures({
  dir: `${import.meta.dir}/ModelGatewayLive`,
  registry: gatewaySteps,
  world: () => new GatewayWorld(),
  after: (world) => world.dispose(),
  skip: () => (installed ? null : "the codex CLI is not installed"),
  timeoutMs: 120_000,
});
