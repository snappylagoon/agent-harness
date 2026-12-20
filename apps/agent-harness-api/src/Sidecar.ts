#!/usr/bin/env bun
import { consumerRows } from "./ConsumerPlugins";
import { bundledOptions } from "./Modules";
import { serve } from "./Serve";

try {
  process.env["AGENT_HARNESS_EXIT_ON_STDIN_CLOSE"] ??= "1";
  const running = await serve(process.argv.slice(2), process.env, (line) => console.log(line), {
    ...bundledOptions(),
    defaultAgentModel: "fake:scripted",
    defaultPlugins: (dir) => consumerRows(dir) as never,
  });
  if (running !== null) {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => void running.server.stop());
    }
    await running.server.closed;
  }
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
