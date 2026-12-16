// The compiled app loads its modules from the module map, through the plugin loader, which copies option values: the local engine (a class) must still arrive with its methods.
import { expect, test } from "bun:test";
import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { startServer, cleanup } from "../api/Support";
class Port { availability() { return { available: true as const }; } async transcribe() { return "x"; } }
test("the engine given to a host that loads its modules from the compiled map keeps its methods", async () => {
  const run = await startServer({ modules: BUNDLED_MODULES, localTranscriber: new Port() } as any);
  const svc: any = (run.host as any).kernel?.root?.get("localTranscriber");
  expect(svc.availability("m")).toEqual({ available: true });
  await cleanup();
}, 60000);
